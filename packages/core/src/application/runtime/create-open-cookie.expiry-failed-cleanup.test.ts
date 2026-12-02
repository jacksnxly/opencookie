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

  it("keeps the expiry order when the cleanup succeeds", async () => {
    const fixture = await expiringClient();
    fixture.succeed();
    fixture.expire();

    await fixture.client.refresh();

    expect(fixture.calls).toEqual(["reconcile", "broadcast"]);
  });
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
    calls.length = 0;
    broadcasts.length = 0;

    await deciding.rejectAll();
    failReconcile = true;
    await expect(other.adoptStoredDecision()).rejects.toBe(CLEANUP_FAILED);

    expect(calls).toEqual(["reconcile", "broadcast"]);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]?.runtime.permittedPurposeIds).toEqual([]);
  });
});
