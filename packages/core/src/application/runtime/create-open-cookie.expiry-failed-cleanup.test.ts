import { describe, expect, it, vi } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  type ConsentRuntimeTransitionEffect,
  type DecisionStore,
  type PersistedConsentState,
  type PersistedDecisionRecord,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// When a visitor's decision expires, or another tab stores a decision that
// opens nothing, the page is blocked first and the host hears the projection
// second. A blocking cleanup that fails must not keep the host from hearing
// it, or Consent Mode keeps treating consent as granted while nothing is
// permitted. The failure still reaches the caller.

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({ purposes: [{ id: "analytics" }] }),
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

function twoPurposePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "advertising" }],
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
      {
        access: "optional",
        id: "ads-script",
        purposeIds: ["advertising"],
        serviceId: "ads",
      },
    ],
    services: [{ id: "metrics" }, { id: "ads" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

function grantRecord(): PersistedDecisionRecord {
  const { policySnapshot } = runtimePolicy();
  return {
    catalogueDigest: policySnapshot.catalogueDigest,
    decidedAt: 1_000,
    decisionSurfaceDigest: policySnapshot.decisionSurfaceDigest,
    decisions: { analytics: "granted" },
    expiresAt: 10_000,
    method: "accept-all",
    policyVersion: policySnapshot.policyVersion,
    recordId: "record-1",
    revision: 1,
  };
}

function memoryStore(initial: PersistedConsentState): DecisionStore {
  let durable: PersistedConsentState | null = initial;
  const equal = (
    left: PersistedConsentState | null,
    right: PersistedConsentState | null,
  ): boolean =>
    left === null || right === null
      ? left === right
      : persistedConsentStatesEqual(left, right);
  return {
    clear: () => {
      durable = null;
      return Promise.resolve();
    },
    clearIfCurrent: (expected) => {
      if (!equal(durable, expected)) return Promise.resolve("conflict");
      durable = null;
      return Promise.resolve("cleared");
    },
    compareAndSet: (expected, candidate) => {
      if (!equal(durable, expected)) {
        return Promise.resolve({ status: "conflict" });
      }
      durable = structuredClone(candidate);
      return Promise.resolve({ status: "written" });
    },
    read: () =>
      Promise.resolve(
        durable === null
          ? { status: "missing" as const }
          : { state: structuredClone(durable), status: "stored" as const },
      ),
  };
}

const CLEANUP_FAILED = new Error("declared cookie could not be deleted");

// An adoption resolves once its decision is published; its ports run after.
const flush = async () => {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

async function expiringClient() {
  let now = 9_999;
  let transition = 0;
  const calls: string[] = [];
  const broadcast = vi.fn<
    (effect: ConsentRuntimeTransitionEffect) => Promise<void>
  >(() => {
    calls.push("broadcast");
    return Promise.resolve();
  });
  let failReconcile = true;
  const reconcile = vi.fn<
    (effect: ConsentRuntimeTransitionEffect) => Promise<void>
  >(() => {
    calls.push("reconcile");
    return failReconcile ? Promise.reject(CLEANUP_FAILED) : Promise.resolve();
  });
  const client = createOpenCookie({
    broadcast,
    consentDurationMs: 9_000,
    idGenerator: (kind) =>
      kind === "record"
        ? "record-generated"
        : `transition-${String(++transition)}`,
    now: () => now,
    reconcile,
    ...runtimePolicy(),
    store: memoryStore({ record: grantRecord() }),
  });
  await client.initialize();
  broadcast.mockClear();
  reconcile.mockClear();
  calls.length = 0;
  return {
    broadcast,
    calls,
    client,
    expire: () => {
      now = 10_000;
    },
    reconcile,
    succeed: () => {
      failReconcile = false;
    },
  };
}

describe("createOpenCookie after an expiry whose cleanup fails", () => {
  it("broadcasts the expired projection when the expiry's reconcile fails", async () => {
    const fixture = await expiringClient();
    fixture.expire();

    await expect(fixture.client.refresh()).rejects.toBe(CLEANUP_FAILED);

    expect(fixture.broadcast).toHaveBeenCalledTimes(1);
    const effect = fixture.broadcast.mock.calls[0]?.[0];
    expect(effect?.runtime.consentEvaluation.status).toBe("expired");
    expect(effect?.runtime.permittedPurposeIds).toEqual([]);
    expect(fixture.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
  });

  it("retries only the reconcile after a failed expiry cleanup", async () => {
    const fixture = await expiringClient();
    fixture.expire();
    await expect(fixture.client.refresh()).rejects.toBe(CLEANUP_FAILED);
    expect(fixture.broadcast).toHaveBeenCalledTimes(1);
    fixture.succeed();

    await expect(fixture.client.refresh()).resolves.toBeDefined();

    expect(fixture.reconcile).toHaveBeenCalledTimes(2);
    expect(fixture.broadcast).toHaveBeenCalledTimes(1);
  });

  it("retries the reconcile and then the broadcast after both failed at expiry", async () => {
    let now = 9_999;
    let transition = 0;
    const calls: string[] = [];
    let failReconcile = false;
    let failBroadcast = false;
    const broadcastFailure = new Error("broadcast failed");
    const client = createOpenCookie({
      broadcast: () => {
        calls.push("broadcast");
        if (!failBroadcast) return Promise.resolve();
        failBroadcast = false;
        return Promise.reject(broadcastFailure);
      },
      consentDurationMs: 9_000,
      idGenerator: (kind) =>
        kind === "record"
          ? "record-generated"
          : `transition-${String(++transition)}`,
      now: () => now,
      reconcile: () => {
        calls.push("reconcile");
        if (!failReconcile) return Promise.resolve();
        failReconcile = false;
        return Promise.reject(CLEANUP_FAILED);
      },
      ...runtimePolicy(),
      store: memoryStore({ record: grantRecord() }),
    });
    await client.initialize();
    calls.length = 0;
    failReconcile = true;
    failBroadcast = true;
    now = 10_000;

    await expect(client.refresh()).rejects.toBe(CLEANUP_FAILED);
    expect(calls).toEqual(["reconcile", "broadcast"]);
    calls.length = 0;

    await expect(client.refresh()).resolves.toBeDefined();

    expect(calls).toEqual(["reconcile", "broadcast"]);
  });

  it("keeps the expiry order when the cleanup succeeds", async () => {
    const fixture = await expiringClient();
    fixture.succeed();
    fixture.expire();

    await fixture.client.refresh();

    expect(fixture.calls).toEqual(["reconcile", "broadcast"]);
  });

  it.each(["accept", "reject"] as const)(
    "lets a newer %s win over an expiry whose cleanup is still failing",
    async (decision) => {
      let now = 9_999;
      let transition = 0;
      const calls: {
        port: string;
        permitted: readonly string[];
        transitionId: string;
      }[] = [];
      let rejectHeld: ((reason: unknown) => void) | undefined;
      let held = true;
      const record = (port: string, effect: ConsentRuntimeTransitionEffect) => {
        calls.push({
          port,
          permitted: [...effect.runtime.permittedPurposeIds],
          transitionId: effect.transitionId,
        });
      };
      const client = createOpenCookie({
        broadcast: (effect) => {
          record("broadcast", effect);
          return Promise.resolve();
        },
        consentDurationMs: 9_000,
        idGenerator: (kind) =>
          kind === "record"
            ? `record-${String(++transition)}`
            : `transition-${String(++transition)}`,
        now: () => now,
        reconcile: (effect) => {
          record("reconcile", effect);
          if (held) return Promise.resolve();
          held = true;
          return new Promise<void>((_resolve, reject) => {
            rejectHeld = reject;
          });
        },
        ...runtimePolicy(),
        store: memoryStore({ record: grantRecord() }),
      });
      await client.initialize();
      calls.length = 0;
      held = false;
      now = 10_000;

      const expiring = client.refresh().then(
        () => undefined,
        (reason: unknown) => reason,
      );
      await vi.waitFor(() => {
        expect(calls.map((call) => call.port)).toEqual(["reconcile"]);
      });
      const expiryId = calls[0]?.transitionId;
      const decided =
        decision === "accept" ? client.acceptAll() : client.rejectAll();
      await Promise.resolve();
      rejectHeld?.(CLEANUP_FAILED);
      await expiring;
      await decided;
      const permitted = decision === "accept" ? ["analytics"] : [];
      await vi.waitFor(() => {
        expect(calls.at(-1)).toMatchObject({ permitted, port: "reconcile" });
      });
      await client.refresh().catch(() => undefined);

      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        permitted,
      );
      expect(
        calls.filter((call) => call.port === "broadcast").at(-1)?.permitted,
      ).toEqual(permitted);
      expect(
        calls.filter((call) => call.port === "reconcile").at(-1)?.permitted,
      ).toEqual(permitted);
      // No expiry broadcast comes after the newer decision's broadcast. The
      // expiry is told apart by its transition, since a refusal permits
      // nothing too.
      const decidedBroadcasts = calls
        .map((call, index) => ({ call, index }))
        .filter(
          ({ call }) =>
            call.port === "broadcast" && call.transitionId !== expiryId,
        );
      const last = decidedBroadcasts.at(-1)?.index ?? -1;
      expect(last).toBeGreaterThanOrEqual(0);
      expect(
        calls
          .slice(last + 1)
          .filter(
            (call) =>
              call.port === "broadcast" && call.transitionId === expiryId,
          ),
      ).toEqual([]);
    },
  );
});

describe("adopting a narrowing whose cleanup fails", () => {
  it("broadcasts a narrowing adoption when its reconcile fails", async () => {
    const storage = new Map<string, string>();
    const store = createLocalStorageDecisionStore({
      key: "opencookie.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        removeItem: (key) => {
          storage.delete(key);
        },
        setItem: (key, value) => {
          storage.set(key, value);
        },
      },
    });
    let sequence = 0;
    const calls: string[] = [];
    const broadcasts: ConsentRuntimeTransitionEffect[] = [];
    let failReconcile = false;
    const base = {
      consentDurationMs: 86_400_000,
      idGenerator: (kind: string) => `${kind}-${String((sequence += 1))}`,
      now: () => 5_000,
      ...runtimePolicy(),
      store,
    };
    const deciding = createOpenCookie(base);
    const other = createOpenCookie({
      ...base,
      broadcast: (effect) => {
        calls.push("broadcast");
        broadcasts.push(effect);
        return Promise.resolve();
      },
      reconcile: () => {
        calls.push("reconcile");
        return failReconcile
          ? Promise.reject(CLEANUP_FAILED)
          : Promise.resolve();
      },
    });
    await deciding.initialize();
    await other.initialize();
    await deciding.acceptAll();
    expect(await other.adoptStoredDecision()).toBe("adopted");
    await flush();
    calls.length = 0;
    broadcasts.length = 0;

    await deciding.rejectAll();
    failReconcile = true;
    expect(await other.adoptStoredDecision()).toBe("adopted");
    await flush();

    expect(calls).toEqual(["reconcile", "broadcast"]);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]?.runtime.permittedPurposeIds).toEqual([]);
  });

  it("does not throw a narrowing adoption's cleanup failure when its broadcast fails too", async () => {
    const storage = new Map<string, string>();
    const store = createLocalStorageDecisionStore({
      key: "opencookie.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        removeItem: (key) => {
          storage.delete(key);
        },
        setItem: (key, value) => {
          storage.set(key, value);
        },
      },
    });
    let sequence = 0;
    const broadcastFailure = new Error("broadcast failed");
    const broadcast = vi.fn<
      (effect: ConsentRuntimeTransitionEffect) => Promise<void>
    >(() => Promise.reject(broadcastFailure));
    let failing = false;
    const base = {
      consentDurationMs: 86_400_000,
      idGenerator: (kind: string) => `${kind}-${String((sequence += 1))}`,
      now: () => 5_000,
      ...runtimePolicy(),
      store,
    };
    const deciding = createOpenCookie(base);
    const other = createOpenCookie({
      ...base,
      broadcast: (effect) => (failing ? broadcast(effect) : Promise.resolve()),
      reconcile: () =>
        failing ? Promise.reject(CLEANUP_FAILED) : Promise.resolve(),
    });
    await deciding.initialize();
    await other.initialize();
    await deciding.acceptAll();
    expect(await other.adoptStoredDecision()).toBe("adopted");
    await flush();

    await deciding.rejectAll();
    failing = true;
    expect(await other.adoptStoredDecision()).toBe("adopted");
    await flush();

    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast.mock.calls[0]?.[0].runtime.permittedPurposeIds).toEqual(
      [],
    );
  });

  it.each(["accept", "reject"] as const)(
    "lets a newer %s win over a narrowing adoption whose cleanup is still failing",
    async (decision) => {
      const storage = new Map<string, string>();
      const store = createLocalStorageDecisionStore({
        key: "opencookie.consent",
        schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
        storage: {
          getItem: (key) => storage.get(key) ?? null,
          removeItem: (key) => {
            storage.delete(key);
          },
          setItem: (key, value) => {
            storage.set(key, value);
          },
        },
      });
      let sequence = 0;
      const calls: {
        port: string;
        permitted: readonly string[];
        transitionId: string;
      }[] = [];
      let hold = false;
      let rejectHeld: ((reason: unknown) => void) | undefined;
      const record = (port: string, effect: ConsentRuntimeTransitionEffect) => {
        calls.push({
          port,
          permitted: [...effect.runtime.permittedPurposeIds],
          transitionId: effect.transitionId,
        });
      };
      const base = {
        consentDurationMs: 86_400_000,
        idGenerator: (kind: string) => `${kind}-${String((sequence += 1))}`,
        now: () => 5_000,
        ...twoPurposePolicy(),
        store,
      };
      const deciding = createOpenCookie(base);
      const other = createOpenCookie({
        ...base,
        broadcast: (effect) => {
          record("broadcast", effect);
          return Promise.resolve();
        },
        reconcile: (effect) => {
          record("reconcile", effect);
          if (!hold) return Promise.resolve();
          hold = false;
          return new Promise<void>((_resolve, reject) => {
            rejectHeld = reject;
          });
        },
      });
      await deciding.initialize();
      await other.initialize();
      await deciding.acceptAll();
      expect(await other.adoptStoredDecision()).toBe("adopted");
      await flush();
      // Another tab keeps analytics only. This tab adopts it, and its cleanup
      // of advertising hangs, then fails.
      await deciding.savePreferences(["analytics"]);
      calls.length = 0;
      hold = true;
      const adopting = other.adoptStoredDecision();
      await vi.waitFor(() => {
        expect(rejectHeld).toBeDefined();
      });
      const adoptedId = calls[0]?.transitionId;
      expect(calls).toEqual([
        {
          permitted: ["analytics"],
          port: "reconcile",
          transitionId: adoptedId,
        },
      ]);
      const decided =
        decision === "accept" ? other.acceptAll() : other.rejectAll();
      const permitted =
        decision === "accept" ? ["advertising", "analytics"] : [];
      // A refusal skips the queue, so its broadcast goes out while the
      // adoption's cleanup still hangs. A grant waits for it.
      await vi.waitFor(() => {
        expect(storage.get("opencookie.consent")).toContain(
          decision === "accept" ? '"accept-all"' : '"reject-all"',
        );
      });
      if (decision === "reject") {
        await vi.waitFor(() => {
          expect(
            calls.some(
              (call) =>
                call.port === "broadcast" && call.transitionId !== adoptedId,
            ),
          ).toBe(true);
        });
      }
      // The adoption does not wait for its ports.
      expect(await adopting).toBe("adopted");
      rejectHeld?.(CLEANUP_FAILED);
      await flush();
      await decided;
      expect(other.getSnapshot().runtime.permittedPurposeIds).toEqual(
        permitted,
      );
      // The newer choice's broadcast is the last word. An adoption broadcast
      // after a refusal would tell Consent Mode that analytics is granted.
      const decidedBroadcasts = calls
        .map((call, index) => ({ call, index }))
        .filter(
          ({ call }) =>
            call.port === "broadcast" && call.transitionId !== adoptedId,
        );
      const last = decidedBroadcasts.at(-1);
      expect(last?.call.permitted).toEqual(permitted);
      expect(
        calls
          .slice((last?.index ?? -1) + 1)
          .filter((call) => call.port === "broadcast"),
      ).toEqual([]);
    },
  );
});
