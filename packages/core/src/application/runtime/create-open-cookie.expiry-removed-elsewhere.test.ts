import { describe, expect, it, vi } from "vitest";

import {
  type ConsentRuntimeTransitionEffect,
  createOpenCookie,
  type DecisionStore,
  type DecisionStoreReadResult,
  type OpenCookieOptions,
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

// A tab can hold an expired decision that another page has already removed
// from the store: a page in a region the site lists as opt-out keeps it, and a
// tab whose expiry steps still run has not removed it yet. The visitor's next
// choice there is saved on its first attempt, as it is when nothing was
// removed.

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
type Removal = "at once" | "applied at once and acknowledged later";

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

type PageOptions = Pick<OpenCookieOptions, "broadcast" | "regionProfile">;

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

/** A visitor in California, a region the site lists as opt-out. */
const LISTED: NonNullable<OpenCookieOptions["regionProfile"]> = {
  optOutPurposeIds: ["analytics"],
  optOutRegions: ["US"],
  region: "US-CA",
};

const CHOICES = [
  ["rejectAll", "denied"],
  ["acceptAll", "granted"],
] as const;

/** Lets every store call the page started settle. */
const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });

describe("a choice in a tab whose expired decision another page removed", () => {
  it.each(CHOICES)(
    "saves %s on its first attempt in a listed opt-out region",
    async (choice, decision) => {
      const memory = memoryStore({ record: grant() });
      const later = { now: 20_000 };
      const listed = page(memory.store, later, { regionProfile: LISTED });
      await listed.initialize();
      await settle();
      expect(evaluation(listed)).toEqual(EXPIRED);
      expect(memory.stored()).toEqual({ record: grant() });

      const other = page(memory.store, later);
      await other.initialize();
      await vi.waitFor(() => {
        expect(memory.stored()).toBeNull();
      });

      const result = await listed[choice]();

      expect(result.outcome).toBe("committed");
      expect(listed.getSnapshot().lastPersistenceStatus).toBe("confirmed");
      expect(memory.stored()?.pendingGrant).toBeUndefined();
      expect(memory.stored()).toMatchObject({
        record: { decisions: { analytics: decision } },
      });
    },
  );

  it.each(CHOICES)(
    "saves %s made while the tab's expiry broadcast still runs",
    async (choice, decision) => {
      const memory = memoryStore({ record: grant() });
      const clock = { now: 5_000 };
      const broadcastDone = hold();
      const broadcast = vi.fn((effect: ConsentRuntimeTransitionEffect) =>
        effect.runtime.consentEvaluation.status === "expired"
          ? broadcastDone.promise
          : Promise.resolve(),
      );
      const tab = page(memory.store, clock, { broadcast });
      await tab.initialize();

      clock.now = EXPIRES;
      const expiring = tab.refresh();
      await vi.waitFor(() => {
        expect(evaluation(tab)).toEqual(EXPIRED);
      });
      const other = page(memory.store, { now: EXPIRES });
      await other.initialize();
      await vi.waitFor(() => {
        expect(memory.stored()).toBeNull();
      });

      const made = tab[choice]();
      await settle();
      broadcastDone.release();
      await expiring;
      await made;
      // An acceptance waits for the expiry's broadcast before its own, so it
      // may still be pending when its call returns, as it is when nothing
      // was removed.
      await vi.waitFor(() => {
        expect(tab.getSnapshot().lastPersistenceStatus).toBe("confirmed");
      });

      expect(memory.stored()?.pendingGrant).toBeUndefined();
      expect(memory.stored()).toMatchObject({
        record: { decisions: { analytics: decision } },
      });
    },
  );
});

describe("an adoption in a tab whose expired decision another page removed", () => {
  it("finds the store unchanged in a listed opt-out region", async () => {
    const memory = memoryStore({ record: grant() });
    const later = { now: 20_000 };
    const listed = page(memory.store, later, { regionProfile: LISTED });
    await listed.initialize();
    await settle();
    const other = page(memory.store, later);
    await other.initialize();
    await vi.waitFor(() => {
      expect(memory.stored()).toBeNull();
    });

    await expect(listed.adoptStoredDecision()).resolves.toBe("unchanged");
    expect(evaluation(listed)).toEqual(EXPIRED);
  });

  it("finds the store unchanged while the tab's expiry broadcast still runs", async () => {
    const memory = memoryStore({ record: grant() });
    const clock = { now: 5_000 };
    const broadcastDone = hold();
    const tab = page(memory.store, clock, {
      broadcast: (effect) =>
        effect.runtime.consentEvaluation.status === "expired"
          ? broadcastDone.promise
          : Promise.resolve(),
    });
    await tab.initialize();
    clock.now = EXPIRES;
    const expiring = tab.refresh();
    await vi.waitFor(() => {
      expect(evaluation(tab)).toEqual(EXPIRED);
    });
    const other = page(memory.store, { now: EXPIRES });
    await other.initialize();
    await vi.waitFor(() => {
      expect(memory.stored()).toBeNull();
    });

    await expect(tab.adoptStoredDecision()).resolves.toBe("unchanged");
    broadcastDone.release();
    await expiring;
    expect(evaluation(tab)).toEqual(EXPIRED);
  });
});

describe("a choice after one made during the removal", () => {
  it("is saved over the rejection the removal left in place", async () => {
    const memory = memoryStore(
      { record: grant() },
      "applied at once and acknowledged later",
    );
    const client = page(memory.store, { now: 20_000 });
    await client.initialize();
    await vi.waitFor(() => {
      expect(memory.removing()).toBe(true);
    });
    const rejected = client.rejectAll();
    await settle();
    memory.acknowledge();
    expect((await rejected).outcome).toBe("committed");

    const accepted = await client.acceptAll();

    expect(accepted.outcome).toBe("committed");
    expect(memory.stored()?.pendingGrant).toBeUndefined();
    expect(memory.stored()).toMatchObject({
      record: { decisions: { analytics: "granted" } },
    });
  });
});
