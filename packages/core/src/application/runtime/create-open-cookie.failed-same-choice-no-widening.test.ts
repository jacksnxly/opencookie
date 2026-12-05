import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  type DecisionStore,
  type OpenCookie,
  type PersistedConsentState,
  type ProcessingRestrictionSet,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// Global Privacy Control already blocks every purpose the stored grant names,
// so choosing that grant again would permit nothing the page does not already
// permit. After a denial fails to save and fails to clear the grant, that
// choice is still staged and counted only once it is read back.

const GRANTED = ["advertising", "analytics"] as const;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "advertising" }, { id: "analytics" }],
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
        id: "advertising-script",
        purposeIds: ["advertising"],
        serviceId: "ads",
      },
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "metrics",
      },
    ],
    services: [{ id: "ads" }, { id: "metrics" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");

  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

function statesEqual(
  left: PersistedConsentState | null,
  right: PersistedConsentState | null,
): boolean {
  if (left === null || right === null) return left === right;
  return persistedConsentStatesEqual(left, right);
}

function exactStateStore(initial: PersistedConsentState | null = null): {
  readonly store: DecisionStore;
  readonly stored: () => PersistedConsentState | null;
} {
  let durable = initial;
  return {
    store: {
      clear: () => {
        durable = null;
        return Promise.resolve();
      },
      clearIfCurrent: (expected) => {
        if (durable === null) return Promise.resolve("cleared" as const);
        if (!statesEqual(durable, expected)) {
          return Promise.resolve("conflict" as const);
        }
        durable = null;
        return Promise.resolve("cleared" as const);
      },
      compareAndSet: (expected, candidate) => {
        if (!statesEqual(durable, expected)) {
          return Promise.resolve({ status: "conflict" as const });
        }
        durable = candidate;
        return Promise.resolve({ status: "written" as const });
      },
      read: () =>
        Promise.resolve(
          durable === null
            ? { status: "missing" as const }
            : { state: durable, status: "stored" as const },
        ),
    },
    stored: () => durable,
  };
}

function restriction(purposeIds: readonly string[]): ProcessingRestrictionSet {
  return {
    purposeIds,
    resourceIds: [],
    serviceIds: [],
    source: "gpc",
  };
}

function openCookie(
  store: DecisionStore,
  now: () => number,
  restricted: readonly string[] = [],
): OpenCookie {
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now,
    ...runtimePolicy(),
    ...(restricted.length === 0
      ? {}
      : { privacyRestrictions: restriction(restricted) }),
    store,
  });
}

/** The decision an earlier visit stored through a real client. */
async function storedGrant(): Promise<PersistedConsentState> {
  const memory = exactStateStore();
  const client = openCookie(memory.store, () => 1_000);
  await client.initialize();
  const result = await client.savePreferences([...GRANTED]);
  const stored = memory.stored();
  if (
    result.outcome !== "committed" ||
    stored?.record?.method !== "granular" ||
    stored.record.decisions["advertising"] !== "granted" ||
    stored.record.decisions["analytics"] !== "granted"
  ) {
    throw new Error(
      "The earlier visit must store a granular grant of both purposes.",
    );
  }
  return stored;
}

describe("a same choice after a failed denial that does not widen the page", () => {
  it("saves the stored decision again when the record would permit nothing new", async () => {
    const memory = exactStateStore(await storedGrant());
    let open = true;
    const refuse = () => Promise.reject(new Error("write unavailable"));
    const client = openCookie(
      {
        clear: () => (open ? memory.store.clear() : refuse()),
        clearIfCurrent: (expected) =>
          open ? memory.store.clearIfCurrent(expected) : refuse(),
        compareAndSet: (expected, candidate) =>
          open ? memory.store.compareAndSet(expected, candidate) : refuse(),
        read: () => memory.store.read(),
      },
      () => 2_000,
      GRANTED,
    );
    await client.initialize();
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "active",
      lastPersistenceStatus: "confirmed",
      runtime: { permittedPurposeIds: [] },
    });

    open = false;
    await expect(client.rejectAll()).resolves.toMatchObject({
      diagnostics: [
        { code: "denial-persistence-failed" },
        { code: "denial-clear-failed" },
      ],
      outcome: "degraded",
    });
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "not-applicable",
      lastPersistenceStatus: "failed",
      runtime: { permittedPurposeIds: [] },
    });
    expect(client.getSnapshot()).not.toHaveProperty("pendingGrant");
    expect(memory.stored()?.record?.decisions).toEqual({
      advertising: "granted",
      analytics: "granted",
    });

    open = true;
    const saved = await client.savePreferences([...GRANTED]);

    expect(saved).toMatchObject({ outcome: "committed" });
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "active",
      lastPersistenceStatus: "confirmed",
    });
    expect(client.getSnapshot()).not.toHaveProperty("pendingGrant");
    expect(memory.stored()?.pendingGrant).toBeUndefined();
    expect(memory.stored()?.record?.decisions).toEqual({
      advertising: "granted",
      analytics: "granted",
    });
    expect(memory.stored()?.record?.method).toBe("granular");
  });
});
