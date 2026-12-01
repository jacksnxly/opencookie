import { describe, expect, it } from "vitest";

import {
  createAutoOpenCookieFactory,
  type AutoOpenCookieController,
  type ConsentRuntimeDecisionResult,
  type ConsentRuntimeTransitionEffect,
  type OpenCookie,
  type OpenCookieWithdrawalResult,
} from "../auto.js";
import {
  createSequentialIdGenerator,
  createTestClock,
  deferred,
  waitUntil,
} from "./auto-product-test-fixtures.test-helper.js";

// The auto factory enforces each reconcile effect on the declared resources
// itself, then passes the effect to the caller's reconcile. The caller hears
// every effect once that enforcement has settled, whether it succeeded or
// failed, so a correction or a denial whose cleanup fails still narrows what
// the caller announces. A failed enforcement still fails the reconcile, so
// the decision reports it as before.

const CONSENT_DURATION_MS = 60_000;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const outcomeOf = (
  result: ConsentRuntimeDecisionResult | OpenCookieWithdrawalResult,
) => ({
  codes:
    "diagnostics" in result
      ? (result.diagnostics ?? []).map(({ code }) => code)
      : [],
  outcome: result.outcome,
});

// One declared resource whose controller logs each operation, with a caller
// whose reconcile logs each effect it hears. The cleanup can fail, as for a
// cookie it cannot delete, or be held open until released. Once the
// activation fails, the first write stages a choice and the second activates
// it; that one and every later write throw.
function autoClient() {
  const log: string[] = [];
  const heard: ConsentRuntimeTransitionEffect[] = [];
  const values = new Map<string, string>();
  const clock = createTestClock();
  const cleanup: { fails: boolean; held?: Promise<void> } = { fails: false };
  let armedWrites: number | undefined;
  let active = false;
  const done = <T>(entry: string, value: T): Promise<T> => {
    log.push(entry);
    return Promise.resolve(value);
  };
  const controller: AutoOpenCookieController = {
    block: () => done("block", { irreversibleEffects: [] }),
    cleanup: async () => {
      if (cleanup.held !== undefined) {
        log.push("cleanup held");
        await cleanup.held;
      }
      if (cleanup.fails) {
        log.push("cleanup failed");
        throw new Error("Declared cookies could not be deleted.");
      }
      return done("cleanup", { irreversibleEffects: [] });
    },
    discover: () =>
      done(
        `discover ${active ? "active" : "dormant"}`,
        active ? "active" : "dormant",
      ),
    start: () => {
      active = true;
      return done("start", { irreversibleEffects: [] });
    },
    stop: () => {
      active = false;
      return done("stop", undefined);
    },
  };
  const client = createAutoOpenCookieFactory({
    consentDurationMs: CONSENT_DURATION_MS,
  }).create({
    controllers: { "analytics-script": controller },
    idGenerator: createSequentialIdGenerator(),
    now: clock.now,
    persistence: {
      kind: "local-storage",
      storage: {
        getItem: (key) => values.get(key) ?? null,
        removeItem: (key) => {
          values.delete(key);
        },
        setItem: (key, value) => {
          if (armedWrites !== undefined) {
            armedWrites += 1;
            if (armedWrites >= 2) throw new Error("Storage write unavailable.");
          }
          values.set(key, value);
        },
      },
    },
    reconcile: (effect) => {
      heard.push(effect);
      const permitted = effect.runtime.permittedPurposeIds.join(", ");
      log.push(`reconcile ${effect.transitionId}: ${permitted || "nothing"}`);
      return Promise.resolve();
    },
    resources: [{ id: "analytics-script", serviceId: "analytics-service" }],
  });
  return {
    cleanup,
    client,
    expire: () => {
      clock.advance(CONSENT_DURATION_MS + 1_000);
    },
    failActivation: () => {
      armedWrites = 0;
    },
    heard,
    log,
  };
}

describe("the auto factory's reconcile after its own enforcement", () => {
  // The drop-in's case: a grant that keeps the purpose starts once the stored
  // decision has expired, and its activation write fails. The correction
  // blocks the running resource, and its cleanup fails.
  it("passes a correction whose enforcement fails, and still reports it", async () => {
    const { cleanup, client, expire, failActivation, log } = autoClient();
    await client.initialize();
    await client.acceptAll();
    expire();
    failActivation();
    cleanup.fails = true;
    const mark = log.length;

    const result = await client.acceptAll();

    expect(log.slice(mark)).toEqual([
      "discover active",
      "stop",
      "block",
      "cleanup failed",
      "reconcile transition-2: nothing",
    ]);
    // The correction is the pending grant's own effect.
    expect(client.getSnapshot().pendingGrant?.transitionId).toBe(
      "transition-2",
    );
    expect(outcomeOf(result)).toEqual({
      codes: [
        "grant-activation-unconfirmed",
        "grant-corrective-reconcile-failed",
      ],
      outcome: "pending",
    });
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  it.each([
    ["Reject all", (client: OpenCookie) => client.rejectAll()],
    ["a withdrawal", (client: OpenCookie) => client.withdrawConsent()],
  ] as const)(
    "passes %s whose enforcement fails, and still reports it",
    async (_denial, deny) => {
      const { cleanup, client, log } = autoClient();
      await client.initialize();
      await client.acceptAll();
      cleanup.fails = true;
      const mark = log.length;

      const result = await deny(client);

      expect(log.slice(mark)).toEqual([
        "discover active",
        "stop",
        "block",
        "cleanup failed",
        "reconcile transition-2: nothing",
      ]);
      expect(outcomeOf(result)).toEqual({
        codes: ["denial-reconcile-failed"],
        outcome: "degraded",
      });
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    },
  );

  it("passes an effect only once the enforcement has settled", async () => {
    const { cleanup, client, log } = autoClient();
    await client.initialize();
    await client.acceptAll();
    const held = deferred();
    cleanup.held = held.promise;
    const mark = log.length;

    const denial = client.rejectAll();
    await waitUntil(() => log.includes("cleanup held"));
    for (let turn = 0; turn < 5; turn += 1) await settle();

    // The cleanup is still in flight, and the caller has heard nothing.
    expect(log.slice(mark)).toEqual([
      "discover active",
      "stop",
      "block",
      "cleanup held",
    ]);
    held.resolve();
    const result = await denial;
    expect(log.slice(mark)).toEqual([
      "discover active",
      "stop",
      "block",
      "cleanup held",
      "cleanup",
      "reconcile transition-2: nothing",
    ]);
    expect(outcomeOf(result)).toEqual({ codes: [], outcome: "committed" });
  });

  it("passes an effect whose enforcement succeeds once, after enforcing it", async () => {
    const { client, heard, log } = autoClient();
    await client.initialize();

    const result = await client.acceptAll();

    expect(log).toEqual([
      "discover dormant",
      "start",
      "reconcile transition-1: analytics",
    ]);
    if (!("effect" in result)) throw new Error("The grant has no effect.");
    expect(heard).toEqual([result.effect]);
    expect(outcomeOf(result)).toEqual({ codes: [], outcome: "committed" });
  });
});
