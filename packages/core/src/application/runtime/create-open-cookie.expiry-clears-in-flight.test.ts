import { describe, expect, it, vi } from "vitest";

import {
  type ConsentRuntimeTransitionEffect,
  createOpenCookie,
  type DecisionStore,
  type DecisionStoreReadResult,
  type OpenCookieOptions,
  type PersistedConsentState,
  type PersistedDecisionRecord,
  type ProcessingRestrictionSet,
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

// An expired decision leaves the store even when the site's broadcast or
// reconcile fails, and the tab then finds the store unchanged. A choice the
// visitor makes while the removal is still in flight is saved, in whichever
// order the store applies the two.

const EXPIRES = 10_000;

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

/** A grant decided at 1 s that expires at 10 s. */
function grant(): PersistedDecisionRecord {
  const { policySnapshot } = runtimePolicy();
  return {
    catalogueDigest: policySnapshot.catalogueDigest,
    decidedAt: 1_000,
    decisionSurfaceDigest: policySnapshot.decisionSurfaceDigest,
    decisions: { analytics: "granted" },
    expiresAt: EXPIRES,
    method: "accept-all",
    policyVersion: policySnapshot.policyVersion,
    recordId: "record-1",
    revision: 1,
  };
}

function hold() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** When a removal takes effect in the store, and when the page hears of it. */
type Removal =
  | "at once"
  | "applied at once and acknowledged later"
  | "applied only when acknowledged";

/** A store with the built-in stores' preconditions. */
function memoryStore(
  initial: PersistedConsentState | null,
  removal: Removal = "at once",
) {
  let durable = initial;
  let removing = false;
  const acknowledged = hold();
  const current = (): DecisionStoreReadResult =>
    durable === null
      ? { status: "missing" }
      : { state: durable, status: "stored" };
  const remove = (expected: PersistedConsentState) => {
    const failure = decisionStoreClearPrecondition(current(), expected);
    if (failure !== undefined) return failure;
    durable = null;
    return "cleared" as const;
  };
  const store: DecisionStore = {
    clear: () => {
      durable = null;
      return Promise.resolve();
    },
    clearIfCurrent: async (expected) => {
      if (removal === "at once") return remove(expected);
      removing = true;
      if (removal === "applied only when acknowledged") {
        await acknowledged.promise;
        return remove(expected);
      }
      const result = remove(expected);
      await acknowledged.promise;
      return result;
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
    acknowledge: acknowledged.release,
    removing: () => removing,
    store,
    stored: () => durable,
  };
}

type PageOptions = Pick<
  OpenCookieOptions,
  "broadcast" | "privacyRestrictions" | "reconcile" | "regionProfile"
>;

function page(
  store: DecisionStore,
  clock: { now: number },
  extra: PageOptions = {},
) {
  const { policySnapshot, resourcePolicy } = runtimePolicy();
  let sequence = 0;
  return createOpenCookie({
    ...extra,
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
    prompt:
      runtime.policyReconciliation?.prompt ?? runtime.consentEvaluation.prompt,
    status: runtime.consentEvaluation.status,
  };
}

const EXPIRED = { permittedPurposeIds: [], prompt: true, status: "expired" };

/** Lets every store call the page started settle. */
const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });

/** A port that fails for the expired projection, and only for it. */
function failingAtExpiry(failure: Error) {
  return vi.fn((effect: ConsentRuntimeTransitionEffect) =>
    effect.runtime.consentEvaluation.status === "expired"
      ? Promise.reject(failure)
      : Promise.resolve(),
  );
}

describe("an expiry whose broadcast or reconcile fails", () => {
  it.each(["broadcast", "reconcile"] as const)(
    "still removes the decision when the %s fails, and the tab then finds the store unchanged",
    async (port) => {
      const memory = memoryStore({ record: grant() });
      const clock = { now: 5_000 };
      const failure = new Error(`The ${port} failed.`);
      const failing = failingAtExpiry(failure);
      const client = page(
        memory.store,
        clock,
        port === "broadcast" ? { broadcast: failing } : { reconcile: failing },
      );
      await client.initialize();

      clock.now = EXPIRES;
      await expect(client.refresh()).rejects.toBe(failure);

      await vi.waitFor(() => {
        expect(memory.stored()).toBeNull();
      });
      await expect(client.adoptStoredDecision()).resolves.toBe("unchanged");
      expect(evaluation(client)).toEqual(EXPIRED);
    },
  );

  it("finds the store unchanged while the expiry's retry is still running", async () => {
    const memory = memoryStore({ record: grant() });
    const clock = { now: 5_000 };
    const failure = new Error("The broadcast failed.");
    const retry = hold();
    let expiredBroadcasts = 0;
    const broadcast = vi.fn((effect: ConsentRuntimeTransitionEffect) => {
      if (effect.runtime.consentEvaluation.status !== "expired") {
        return Promise.resolve();
      }
      expiredBroadcasts += 1;
      return expiredBroadcasts === 1 ? Promise.reject(failure) : retry.promise;
    });
    const client = page(memory.store, clock, { broadcast });
    await client.initialize();
    clock.now = EXPIRES;
    await expect(client.refresh()).rejects.toBe(failure);
    await vi.waitFor(() => {
      expect(memory.stored()).toBeNull();
    });

    const retried = client.refresh();
    await vi.waitFor(() => {
      expect(expiredBroadcasts).toBe(2);
    });

    await expect(client.adoptStoredDecision()).resolves.toBe("unchanged");

    retry.release();
    await retried;
    expect(evaluation(client)).toEqual(EXPIRED);
    expect(memory.stored()).toBeNull();
  });
});

describe("a choice made while the expired decision is leaving the store", () => {
  it.each([
    ["rejectAll", "applied at once and acknowledged later"],
    ["rejectAll", "applied only when acknowledged"],
    ["withdrawConsent", "applied at once and acknowledged later"],
    ["withdrawConsent", "applied only when acknowledged"],
  ] as const)(
    "saves %s when the store's removal is %s",
    async (choice, removal) => {
      const memory = memoryStore({ record: grant() }, removal);
      const client = page(memory.store, { now: 20_000 });
      await client.initialize();
      await vi.waitFor(() => {
        expect(memory.removing()).toBe(true);
      });

      const made = client[choice]();
      await settle();
      memory.acknowledge();
      const result = await made;

      expect(result.outcome).toBe("committed");
      expect(memory.stored()).toMatchObject({
        record: { decisions: { analytics: "denied" } },
      });
      expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    },
  );
});

/** A visitor in California, a region the site lists as opt-out. */
const LISTED: NonNullable<OpenCookieOptions["regionProfile"]> = {
  optOutPurposeIds: ["analytics"],
  optOutRegions: ["US"],
  region: "US-CA",
};

const GPC: ProcessingRestrictionSet = {
  purposeIds: ["analytics"],
  resourceIds: [],
  serviceIds: [],
  source: "gpc",
};

describe("what still holds around the removal", () => {
  it("leaves the decision stored when the store's removal fails, and saves the next choice over it", async () => {
    const working = memoryStore({ record: grant() });
    const control = page(working.store, { now: 20_000 });
    await control.initialize();
    await settle();

    const memory = memoryStore({ record: grant() });
    const client = page(
      {
        ...memory.store,
        clearIfCurrent: () =>
          Promise.reject(new Error("The store is unavailable.")),
      },
      { now: 20_000 },
    );
    await client.initialize();
    await settle();

    expect(memory.stored()).toEqual({ record: grant() });
    expect(evaluation(client)).toEqual(EXPIRED);
    expect(client.getSnapshot().diagnostics).toEqual(
      control.getSnapshot().diagnostics,
    );
    expect(client.getSnapshot().lastPersistenceStatus).toBe(
      control.getSnapshot().lastPersistenceStatus,
    );

    const result = await client.acceptAll();

    expect(result.outcome).toBe("committed");
    expect(memory.stored()).toMatchObject({
      record: { decidedAt: 20_000, decisions: { analytics: "granted" } },
    });
  });

  it("keeps the expired decision in a listed opt-out region when the browser sends Global Privacy Control", async () => {
    const memory = memoryStore({ record: grant() });
    const client = page(
      memory.store,
      { now: 20_000 },
      { privacyRestrictions: GPC, regionProfile: LISTED },
    );

    await client.initialize();
    await settle();

    expect(evaluation(client)).toEqual(EXPIRED);
    expect(memory.stored()).toEqual({ record: grant() });
  });

  it("permits nothing and finds the store unchanged after a rejection the store refused on a first visit", async () => {
    const memory = memoryStore(null);
    const client = page(
      {
        ...memory.store,
        compareAndSet: () =>
          Promise.reject(new Error("The store is unavailable.")),
      },
      { now: 20_000 },
    );
    await client.initialize();

    const result = await client.rejectAll();

    expect(result.outcome).toBe("degraded");
    await expect(client.adoptStoredDecision()).resolves.toBe("unchanged");
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(memory.stored()).toBeNull();
  });
});
