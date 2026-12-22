import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  type ConsentRuntimeTransitionEffect,
  type DecisionStore,
  type OpenCookieIdKind,
  type StorageLike,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// A narrower grant adopted from another tab fails to reach the site, and the
// retry of that signal is where the visitor objects. The objection's reconcile
// fails before the site applies it, including the repair attempted while the
// adoption signal is still allowed to run. The adoption signal then cannot
// send its own effect, and reconcile still has to end on the objection.

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "personalization" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const policySnapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: catalogue.policy,
    policyVersion: "policy-1",
  });
  const resources = defineResourcePolicy({
    policy: catalogue.policy,
    resources: [
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "metrics",
      },
    ],
    services: [{ id: "metrics" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

function memoryStorage(): StorageLike {
  const entries = new Map<string, string>();
  return {
    getItem: (key) => entries.get(key) ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
    setItem: (key, value) => {
      entries.set(key, value);
    },
  };
}

function permitted(effect: ConsentRuntimeTransitionEffect): readonly string[] {
  return effect.runtime.permittedPurposeIds;
}

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function within<Result>(
  promise: Promise<Result>,
  label: string,
  timeoutMs = 2_000,
): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out.`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

describe("createOpenCookie port repair ownership", () => {
  it("ends reconcile on the objection after the retried adoption signal can no longer send itself", async () => {
    const shared = createLocalStorageDecisionStore({
      key: "opencookie.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: memoryStorage(),
    });
    const accepted: Array<{
      readonly permitted: readonly string[];
      readonly port: "broadcast" | "reconcile";
    }> = [];
    let phase: "restore" | "fail-adoption" | "retry" | "objection" = "restore";
    let failedObjectionReconciles = 0;
    let adoptionFailures = 0;
    const adoptionFailed = deferred();
    const open: { visitor?: ReturnType<typeof createOpenCookie> } = {};
    const accept = (
      port: "broadcast" | "reconcile",
      effect: ConsentRuntimeTransitionEffect,
    ) => {
      accepted.push({ permitted: [...permitted(effect)], port });
    };
    const visitorPort =
      (port: "broadcast" | "reconcile") =>
      async (effect: ConsentRuntimeTransitionEffect) => {
        if (phase === "fail-adoption") {
          adoptionFailures += 1;
          if (adoptionFailures === 2) adoptionFailed.resolve();
          throw new Error(`${port} failed during adoption`);
        }
        if (port === "reconcile" && effect.record?.method === "reject-all") {
          failedObjectionReconciles += 1;
          // The objection itself, then the repair from the retried adoption
          // broadcast, both fail before the site enforces them. The next
          // delivery is the one that has to land.
          if (failedObjectionReconciles < 3) {
            throw new Error("reconcile unavailable");
          }
        }
        accept(port, effect);
        if (
          phase === "retry" &&
          port === "broadcast" &&
          permitted(effect).join(",") === "analytics"
        ) {
          phase = "objection";
          const current = open.visitor;
          if (current === undefined) {
            throw new Error("The visitor page is not open.");
          }
          await current.rejectAll();
        }
      };
    const policy = runtimePolicy();
    let generated = 0;
    const ids =
      (prefix: string) =>
      (kind: OpenCookieIdKind): string =>
        `${prefix}-${kind}-${String(++generated)}`;
    const deciding = createOpenCookie({
      consentDurationMs: DAY_MS,
      idGenerator: ids("deciding"),
      now: () => NOW,
      ...policy,
      store: shared,
    });
    const visitor = createOpenCookie({
      broadcast: visitorPort("broadcast"),
      consentDurationMs: DAY_MS,
      idGenerator: ids("visitor"),
      now: () => NOW,
      reconcile: visitorPort("reconcile"),
      ...policy,
      store: shared,
    });
    open.visitor = visitor;

    await deciding.initialize();
    await deciding.acceptAll();
    await visitor.initialize();
    await deciding.savePreferences(["analytics"]);
    phase = "fail-adoption";
    await expect(visitor.adoptStoredDecision()).resolves.toBe("adopted");
    // The adoption answer returns before its signal lane records the failures.
    await within(adoptionFailed.promise, "failed adoption signals");
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    phase = "retry";
    await expect(visitor.refresh()).rejects.toThrow("reconcile unavailable");

    expect(accepted).toEqual([
      {
        permitted: ["analytics", "personalization"],
        port: "broadcast",
      },
      {
        permitted: ["analytics", "personalization"],
        port: "reconcile",
      },
      { permitted: ["analytics"], port: "broadcast" },
      { permitted: [], port: "broadcast" },
      { permitted: [], port: "broadcast" },
      { permitted: [], port: "reconcile" },
    ]);
    expect(visitor.getSnapshot().record?.method).toBe("reject-all");
    expect(visitor.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  // Another tab's grant is staged and still being announced there. This page
  // refuses before it has started, so the grant is blocked while that
  // announcement is open. During the refusal the visitor accepts all. The
  // open announcement must not be rewritten as the refusal, and broadcast
  // must apply the grant.
  it("broadcasts the grant chosen during the refusal while the blocked grant is still open", async () => {
    const shared = createLocalStorageDecisionStore({
      key: "opencookie.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: memoryStorage(),
    });
    const releaseGrant = deferred();
    const grantStarted = deferred();
    const accepted: Array<{
      readonly method: string;
      readonly permitted: readonly string[];
      readonly port: "broadcast" | "reconcile";
    }> = [];
    let releaseBlocked: (() => void) | undefined;
    let blockedGrant = false;
    let choseDuringRefusal = false;
    const open: {
      acceptance?: ReturnType<ReturnType<typeof createOpenCookie>["acceptAll"]>;
      visitor?: ReturnType<typeof createOpenCookie>;
    } = {};
    const visitorPort =
      (port: "broadcast" | "reconcile") =>
      async (effect: ConsentRuntimeTransitionEffect) => {
        const method = effect.record?.method;
        if (method === undefined) {
          throw new Error("A delivered effect has no decision.");
        }
        accepted.push({ method, permitted: [...permitted(effect)], port });
        if (
          port === "broadcast" &&
          method === "accept-all" &&
          permitted(effect).length === 0 &&
          !blockedGrant
        ) {
          blockedGrant = true;
          await new Promise<void>((resolve) => {
            releaseBlocked = resolve;
          });
        }
        if (
          port === "broadcast" &&
          method === "reject-all" &&
          !choseDuringRefusal
        ) {
          choseDuringRefusal = true;
          const current = open.visitor;
          if (current === undefined) {
            throw new Error("The visitor page is not open.");
          }
          open.acceptance = current.acceptAll();
          await within(
            (async () => {
              for (;;) {
                const pending = current.getSnapshot().pendingGrant;
                const granted = pending?.grantedPurposeIds ?? [];
                if (
                  pending?.phase === "broadcast" &&
                  granted.length === 2 &&
                  granted.includes("analytics") &&
                  granted.includes("personalization")
                ) {
                  return;
                }
                await new Promise<void>((resolve) => {
                  setTimeout(resolve, 0);
                });
              }
            })(),
            "grant chosen during the refusal",
          );
        }
        if (port === "reconcile" && method === "reject-all") {
          releaseBlocked?.();
          releaseBlocked = undefined;
        }
      };
    let generated = 0;
    const ids =
      (prefix: string) =>
      (kind: OpenCookieIdKind): string =>
        `${prefix}-${kind}-${String(++generated)}`;
    const policy = runtimePolicy();
    const deciding = createOpenCookie({
      broadcast: async (effect) => {
        if (permitted(effect).length > 0) {
          grantStarted.resolve();
          await releaseGrant.promise;
        }
      },
      consentDurationMs: DAY_MS,
      idGenerator: ids("deciding"),
      now: () => NOW,
      ...policy,
      store: shared,
    });
    let firstRead = true;
    const visitorStore: DecisionStore = {
      clear: () => shared.clear(),
      clearIfCurrent: (expected) => shared.clearIfCurrent(expected),
      compareAndSet: (expected, candidate) =>
        shared.compareAndSet(expected, candidate),
      read: async () => {
        const result = await shared.read();
        if (firstRead) {
          firstRead = false;
          await deciding.rejectAll();
        }
        return result;
      },
    };
    const visitor = createOpenCookie({
      broadcast: visitorPort("broadcast"),
      consentDurationMs: DAY_MS,
      idGenerator: ids("visitor"),
      now: () => NOW,
      reconcile: visitorPort("reconcile"),
      ...policy,
      store: visitorStore,
    });
    open.visitor = visitor;

    await deciding.initialize();
    const granting = deciding.acceptAll();
    await within(grantStarted.promise, "staged grant");
    await within(visitor.rejectAll(), "visitor refusal");
    releaseGrant.resolve();
    await within(granting, "other tab's grant");
    const acceptance = open.acceptance;
    if (acceptance === undefined) {
      throw new Error("The visitor did not accept during the refusal.");
    }
    await within(acceptance, "visitor grant");

    expect(accepted).toEqual([
      { method: "accept-all", permitted: [], port: "broadcast" },
      { method: "reject-all", permitted: [], port: "broadcast" },
      { method: "reject-all", permitted: [], port: "reconcile" },
      {
        method: "accept-all",
        permitted: ["analytics", "personalization"],
        port: "broadcast",
      },
    ]);
    expect(visitor.getSnapshot().record?.method).toBe("accept-all");
    expect(visitor.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
      "personalization",
    ]);
  });
});
