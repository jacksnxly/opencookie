import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  type DecisionStore,
  type DecisionStoreReadResult,
  type PersistedConsentState,
  type PersistedDecisionRecord,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import {
  decisionStoreClearPrecondition,
  decisionStorePreconditionFailure,
} from "../persistence/persist-grant.js";

// A tab compares the store with what it last read when another tab writes, or
// when the visitor comes back to it, and asks the store again. Once an expired
// decision has left the store, a tab that already holds nothing finds the
// store unchanged. A stored value it cannot read, or a decision it still holds
// that has vanished, still asks for a reload.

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

/** An accept-all decision stored at 1 s that expires at 10 s. */
function grant(): PersistedDecisionRecord {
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

function memoryStore(initial: PersistedConsentState | null) {
  let durable = initial;
  let override: DecisionStoreReadResult | undefined;
  const current = (): DecisionStoreReadResult =>
    override ??
    (durable === null
      ? { status: "missing" }
      : { state: durable, status: "stored" });
  const store: DecisionStore = {
    clear: () => {
      durable = null;
      return Promise.resolve();
    },
    clearIfCurrent: (expected) => {
      const failure = decisionStoreClearPrecondition(current(), expected);
      if (failure !== undefined) return Promise.resolve(failure);
      durable = null;
      return Promise.resolve("cleared" as const);
    },
    compareAndSet: (expected, candidate) => {
      const failure = decisionStorePreconditionFailure(current(), expected);
      if (failure !== undefined) return Promise.resolve({ status: failure });
      durable = candidate;
      return Promise.resolve({ status: "written" as const });
    },
    read: () => Promise.resolve(current()),
  };
  return {
    /** What another tab, or the visitor's browser, left in the store. */
    replace: (next: PersistedConsentState | null) => {
      override = undefined;
      durable = next;
    },
    /** A stored value this tab cannot read. */
    unreadable: () => {
      override = { reason: "invalid-record", status: "invalid" };
    },
    store,
    stored: () => durable,
  };
}

function page(store: DecisionStore, clock: { now: number }) {
  const { policySnapshot, resourcePolicy } = runtimePolicy();
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: 9_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => clock.now,
    policySnapshot,
    resourcePolicy,
    store,
  });
}

function evaluation(client: ReturnType<typeof page>) {
  const { runtime } = client.getSnapshot();
  return {
    permittedPurposeIds: runtime.permittedPurposeIds,
    status: runtime.consentEvaluation.status,
  };
}

const EXPIRED = { permittedPurposeIds: [], status: "expired" };

/** Lets every store call the page started settle. */
const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });

/** A page whose expired decision has left the store, read or lived through. */
async function expiredAndCleared(
  when: "at the first read" | "while the page is open",
) {
  const memory = memoryStore({ record: grant() });
  const clock = { now: when === "at the first read" ? 20_000 : 5_000 };
  const client = page(memory.store, clock);
  await client.initialize();
  if (when === "while the page is open") {
    clock.now = 20_000;
    await client.refresh();
  }
  await settle();
  expect(memory.stored()).toBeNull();
  expect(evaluation(client)).toEqual(EXPIRED);
  return { client, memory };
}

describe("asking the store again after an expired decision left it", () => {
  it.each(["at the first read", "while the page is open"] as const)(
    "finds it unchanged once the decision expired %s",
    async (when) => {
      const { client, memory } = await expiredAndCleared(when);

      await expect(client.adoptStoredDecision()).resolves.toBe("unchanged");

      expect(memory.stored()).toBeNull();
      expect(evaluation(client)).toEqual(EXPIRED);
    },
  );

  it("still asks for a reload when the store holds a value it cannot read", async () => {
    const { client, memory } = await expiredAndCleared(
      "while the page is open",
    );
    memory.unreadable();

    await expect(client.adoptStoredDecision()).resolves.toBe("unavailable");

    expect(evaluation(client)).toEqual(EXPIRED);
  });

  it("still asks for a reload when a decision it holds has vanished from the store", async () => {
    const memory = memoryStore({ record: grant() });
    const client = page(memory.store, { now: 5_000 });
    await client.initialize();
    await settle();
    expect(evaluation(client)).toEqual({
      permittedPurposeIds: ["analytics"],
      status: "active",
    });
    memory.replace(null);

    await expect(client.adoptStoredDecision()).resolves.toBe("unavailable");
  });

  it.each(["at the first read", "while the page is open"] as const)(
    "still asks for a reload when a grant saved after the decision expired %s has vanished from the store",
    async (when) => {
      const { client, memory } = await expiredAndCleared(when);
      expect((await client.acceptAll()).outcome).toBe("committed");
      await settle();
      expect(evaluation(client)).toEqual({
        permittedPurposeIds: ["analytics"],
        status: "active",
      });
      memory.replace(null);

      await expect(client.adoptStoredDecision()).resolves.toBe("unavailable");
    },
  );
});
