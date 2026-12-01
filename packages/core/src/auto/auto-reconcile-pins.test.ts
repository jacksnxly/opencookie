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
  createMemoryStorage,
  createSequentialIdGenerator,
  createTestClock,
  deferred,
  waitUntil,
} from "./auto-product-test-fixtures.test-helper.js";

// The auto factory enforces each reconcile effect on the declared resources,
// then awaits the caller's reconcile with it, whether that enforcement
// succeeded or failed. So a decision resolves only once the caller's
// reconcile has returned, and a caller's reconcile that rejects is reported
// as that decision's reconcile failure. A grant whose script cannot start
// reaches the caller too, once its enforcement has settled; the decision
// reports the failure, and the stored grant stays permitted.

const CONSENT_DURATION_MS = 60_000;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type DecisionResult = ConsentRuntimeDecisionResult | OpenCookieWithdrawalResult;

const outcomeOf = (result: DecisionResult) => ({
  codes:
    "diagnostics" in result
      ? (result.diagnostics ?? []).map(({ code }) => code)
      : [],
  outcome: result.outcome,
});

// One declared resource whose controller logs each operation. Its start can
// throw, as when the page refuses to insert the script. The caller's
// reconcile logs each effect it hears, then returns or rejects, and can be
// held open until released. A decision passed through `decided` logs when it
// resolves.
function autoClient() {
  const log: string[] = [];
  const heard: ConsentRuntimeTransitionEffect[] = [];
  const caller: { fails: boolean; held?: Promise<void> } = { fails: false };
  const start = { fails: false };
  let active = false;
  const done = <T>(entry: string, value: T): Promise<T> => {
    log.push(entry);
    return Promise.resolve(value);
  };
  const controller: AutoOpenCookieController = {
    block: () => done("block", { irreversibleEffects: [] }),
    cleanup: () => done("cleanup", { irreversibleEffects: [] }),
    discover: () =>
      done(
        `discover ${active ? "active" : "dormant"}`,
        active ? "active" : "dormant",
      ),
    start: () => {
      if (start.fails) {
        log.push("start failed");
        throw new Error("The script could not be inserted.");
      }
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
    now: createTestClock().now,
    persistence: {
      kind: "local-storage",
      storage: createMemoryStorage().storage,
    },
    reconcile: async (effect) => {
      heard.push(effect);
      const permitted = effect.runtime.permittedPurposeIds.join(", ");
      log.push(`reconcile ${effect.transitionId}: ${permitted || "nothing"}`);
      if (caller.held !== undefined) await caller.held;
      if (caller.fails) {
        log.push("reconcile failed");
        throw new Error("The caller's reconcile failed.");
      }
      log.push("reconcile returned");
    },
    resources: [{ id: "analytics-script", serviceId: "analytics-service" }],
  });
  const decided = <Result>(decision: Promise<Result>): Promise<Result> =>
    decision.then((result) => {
      log.push("decided");
      return result;
    });
  return { caller, client, decided, heard, log, start };
}

describe("the auto factory and the caller's reconcile", () => {
  it("resolves a grant only once the caller's reconcile returns", async () => {
    const { caller, client, decided, log } = autoClient();
    await client.initialize();
    const held = deferred();
    caller.held = held.promise;

    const grant = decided(client.acceptAll());
    await waitUntil(() => log.includes("reconcile transition-1: analytics"));
    for (let turn = 0; turn < 5; turn += 1) await settle();

    // The caller's reconcile is still open, and the grant has not resolved.
    expect(log).toEqual([
      "discover dormant",
      "start",
      "reconcile transition-1: analytics",
    ]);
    held.resolve();
    const result = await grant;
    expect(log).toEqual([
      "discover dormant",
      "start",
      "reconcile transition-1: analytics",
      "reconcile returned",
      "decided",
    ]);
    expect(outcomeOf(result)).toEqual({ codes: [], outcome: "committed" });
  });

  it("resolves Reject all after a grant only once the caller's reconcile returns", async () => {
    const { caller, client, decided, log } = autoClient();
    await client.initialize();
    await client.acceptAll();
    const held = deferred();
    caller.held = held.promise;
    const mark = log.length;

    const denial = decided(client.rejectAll());
    await waitUntil(() => log.includes("reconcile transition-2: nothing"));
    for (let turn = 0; turn < 5; turn += 1) await settle();

    // The caller's reconcile is still open, and the denial has not resolved.
    expect(log.slice(mark)).toEqual([
      "discover active",
      "stop",
      "block",
      "cleanup",
      "reconcile transition-2: nothing",
    ]);
    held.resolve();
    const result = await denial;
    expect(log.slice(mark)).toEqual([
      "discover active",
      "stop",
      "block",
      "cleanup",
      "reconcile transition-2: nothing",
      "reconcile returned",
      "decided",
    ]);
    expect(outcomeOf(result)).toEqual({ codes: [], outcome: "committed" });
  });

  it("reports a grant whose caller's reconcile rejects", async () => {
    const { caller, client, decided, log } = autoClient();
    await client.initialize();
    caller.fails = true;

    const result = await decided(client.acceptAll());

    expect(log).toEqual([
      "discover dormant",
      "start",
      "reconcile transition-1: analytics",
      "reconcile failed",
      "decided",
    ]);
    expect(outcomeOf(result)).toEqual({
      codes: ["grant-reconcile-failed"],
      outcome: "degraded",
    });
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  });

  it.each([
    ["Reject all", (client: OpenCookie) => client.rejectAll()],
    ["a withdrawal", (client: OpenCookie) => client.withdrawConsent()],
  ] as const)(
    "reports %s whose caller's reconcile rejects",
    async (_denial, deny) => {
      const { caller, client, decided, log } = autoClient();
      await client.initialize();
      await client.acceptAll();
      caller.fails = true;
      const mark = log.length;

      const result = await decided<DecisionResult>(deny(client));

      expect(log.slice(mark)).toEqual([
        "discover active",
        "stop",
        "block",
        "cleanup",
        "reconcile transition-2: nothing",
        "reconcile failed",
        "decided",
      ]);
      expect(outcomeOf(result)).toEqual({
        codes: ["denial-reconcile-failed"],
        outcome: "degraded",
      });
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    },
  );

  it("passes a grant whose script cannot start once its enforcement has settled, and reports it", async () => {
    const { caller, client, decided, heard, log, start } = autoClient();
    await client.initialize();
    start.fails = true;
    const held = deferred();
    caller.held = held.promise;

    const grant = decided(client.acceptAll());
    await waitUntil(() => log.includes("reconcile transition-1: analytics"));
    for (let turn = 0; turn < 5; turn += 1) await settle();

    // The enforcement failed, and the decision still waits for the caller.
    expect(log).toEqual([
      "discover dormant",
      "start failed",
      "reconcile transition-1: analytics",
    ]);
    held.resolve();
    const result = await grant;
    expect(log).toEqual([
      "discover dormant",
      "start failed",
      "reconcile transition-1: analytics",
      "reconcile returned",
      "decided",
    ]);
    if (!("effect" in result)) throw new Error("The grant has no effect.");
    expect(heard).toEqual([result.effect]);
    expect(outcomeOf(result)).toEqual({
      codes: ["grant-reconcile-failed"],
      outcome: "degraded",
    });
    // The grant is stored and stays permitted; only its script did not start.
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  });
});
