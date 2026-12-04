import { describe, expect, it, vi } from "vitest";

import {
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

// A decision the browser reads as expired leaves the store, so a server that
// reads the same cookie stops permitting at the browser's expiry. In a region
// the site lists as opt-out the expired decision stays, so the banner asks
// again instead of the region's default running.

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

/** A grant decided at 1 s that expires at 10 s, unless overridden. */
function grant(
  overrides: { decidedAt?: number; expiresAt?: number; revision?: number } = {},
): PersistedDecisionRecord {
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
    ...overrides,
  };
}

/**
 * A store with the built-in stores' preconditions. `afterFirstRead` is what
 * another tab stores right after this page's first read.
 */
function memoryStore(
  initial: PersistedConsentState | null,
  afterFirstRead?: PersistedConsentState,
) {
  let durable = initial;
  let reads = 0;
  const current = (): DecisionStoreReadResult =>
    durable === null
      ? { status: "missing" }
      : { state: durable, status: "stored" };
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
    read: () => {
      const result = current();
      reads += 1;
      if (reads === 1 && afterFirstRead !== undefined) durable = afterFirstRead;
      return Promise.resolve(result);
    },
  };
  return { store, stored: () => durable };
}

type RegionProfile = NonNullable<OpenCookieOptions["regionProfile"]>;

/** A visitor in California, a region the site lists as opt-out. */
const LISTED: RegionProfile = {
  optOutPurposeIds: ["analytics"],
  optOutRegions: ["US"],
  region: "US-CA",
};

function page(
  store: DecisionStore,
  clock: { now: number },
  regionProfile?: RegionProfile,
) {
  const { policySnapshot, resourcePolicy } = runtimePolicy();
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: 9_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => clock.now,
    policySnapshot,
    ...(regionProfile === undefined ? {} : { regionProfile }),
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

describe("a decision the browser reads as expired", () => {
  it("leaves the store when the first read finds it expired", async () => {
    const memory = memoryStore({ record: grant() });
    const client = page(memory.store, { now: 20_000 });

    await client.initialize();

    expect(evaluation(client)).toEqual(EXPIRED);
    await vi.waitFor(() => {
      expect(memory.stored()).toBeNull();
    });
    expect(evaluation(client)).toEqual(EXPIRED);
  });

  it("leaves the store when it expires while the page is open", async () => {
    const memory = memoryStore({ record: grant() });
    const clock = { now: 5_000 };
    const client = page(memory.store, clock);
    await client.initialize();
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);

    clock.now = EXPIRES;
    await client.refresh();

    expect(evaluation(client)).toEqual(EXPIRED);
    await vi.waitFor(() => {
      expect(memory.stored()).toBeNull();
    });
  });

  it("stays stored in a region the profile lists as opt-out, so the next load asks again", async () => {
    const memory = memoryStore({ record: grant() });
    const first = page(memory.store, { now: 20_000 }, LISTED);
    await first.initialize();
    await settle();

    expect(evaluation(first)).toEqual(EXPIRED);
    expect(memory.stored()).toEqual({ record: grant() });

    const next = page(memory.store, { now: 21_000 }, LISTED);
    await next.initialize();
    await settle();

    expect(evaluation(next)).toEqual(EXPIRED);
    expect(memory.stored()).toEqual({ record: grant() });
  });

  it("stays stored when it expires while a page in a listed opt-out region is open", async () => {
    const memory = memoryStore({ record: grant() });
    const clock = { now: 5_000 };
    const client = page(memory.store, clock, LISTED);
    await client.initialize();

    clock.now = EXPIRES;
    await client.refresh();
    await settle();

    expect(evaluation(client)).toEqual(EXPIRED);
    expect(memory.stored()).toEqual({ record: grant() });
  });

  it("keeps what another tab stored after the expired read", async () => {
    const fresh = {
      record: grant({ decidedAt: 19_000, expiresAt: 28_000, revision: 2 }),
    };
    const memory = memoryStore({ record: grant() }, fresh);
    const client = page(memory.store, { now: 20_000 });

    await client.initialize();
    await settle();

    expect(memory.stored()).toEqual(fresh);
  });

  it("keeps a choice the visitor is still saving over the expired decision", async () => {
    const candidate = grant({
      decidedAt: 15_000,
      expiresAt: 24_000,
      revision: 2,
    });
    const memory = memoryStore({
      pendingGrant: {
        candidate,
        kind: "decision",
        receiptOccurredAt: 15_000,
        transitionId: "transition-pending",
      },
      record: grant(),
    });
    const client = page(memory.store, { now: 20_000 });

    await client.initialize();
    await settle();

    const stored = memory.stored();
    const kept =
      stored?.record?.decidedAt === 15_000 ||
      (stored?.pendingGrant?.kind === "decision" &&
        stored.pendingGrant.candidate.decidedAt === 15_000);
    expect(kept).toBe(true);
  });

  it("saves the visitor's next choice once the expired decision has left the store", async () => {
    const memory = memoryStore({ record: grant() });
    const client = page(memory.store, { now: 20_000 });
    await client.initialize();
    await vi.waitFor(() => {
      expect(memory.stored()).toBeNull();
    });

    const result = await client.acceptAll();

    expect(result.outcome).toBe("committed");
    expect(memory.stored()).toMatchObject({
      record: { decidedAt: 20_000, decisions: { analytics: "granted" } },
    });
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  });

  it("keeps a withdrawal, which never expires", async () => {
    const { policySnapshot } = runtimePolicy();
    const withdrawal: PersistedDecisionRecord = {
      catalogueDigest: policySnapshot.catalogueDigest,
      decidedAt: 1_000,
      decisionSurfaceDigest: policySnapshot.decisionSurfaceDigest,
      decisions: { analytics: "denied" },
      expiresAt: EXPIRES,
      method: "withdrawal",
      policyVersion: policySnapshot.policyVersion,
      recordId: "record-1",
      revision: 2,
      withdrawnAt: 2_000,
    };
    const memory = memoryStore({ record: withdrawal });
    const client = page(memory.store, { now: 20_000 });

    await client.initialize();
    await settle();

    expect(client.getSnapshot().runtime.consentEvaluation.status).toBe(
      "withdrawn",
    );
    expect(memory.stored()).toEqual({ record: withdrawal });
  });
});
