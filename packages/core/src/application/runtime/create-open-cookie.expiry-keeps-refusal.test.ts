import { describe, expect, it } from "vitest";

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

// A page judges the visitor's region for itself, and may not resolve it, so a
// decision that refuses any purpose stays stored when it expires, on every
// page. A later page in a region the site lists as opt-out then reads the
// expired refusal and asks again, instead of starting as a first visit and
// running the region's default. Only a decision that refuses nothing leaves.

const EXPIRES = 10_000;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "functional" }],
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
        id: "functional-script",
        purposeIds: ["functional"],
        serviceId: "preferences",
      },
    ],
    services: [{ id: "metrics" }, { id: "preferences" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

const DECISIONS = {
  "accept-all": { analytics: "granted", functional: "granted" },
  granular: { analytics: "denied", functional: "granted" },
  "reject-all": { analytics: "denied", functional: "denied" },
} as const;

/** A decision made at 1 s that expires at 10 s. */
function decided(method: keyof typeof DECISIONS): PersistedDecisionRecord {
  const { policySnapshot } = runtimePolicy();
  return {
    catalogueDigest: policySnapshot.catalogueDigest,
    decidedAt: 1_000,
    decisionSurfaceDigest: policySnapshot.decisionSurfaceDigest,
    decisions: DECISIONS[method],
    expiresAt: EXPIRES,
    method,
    policyVersion: policySnapshot.policyVersion,
    recordId: "record-1",
    revision: 1,
  };
}

/** A store with the built-in stores' preconditions. */
function memoryStore(initial: PersistedConsentState | null) {
  let durable = initial;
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
    read: () => Promise.resolve(current()),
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

/** The same site, on a page whose server resolved no region. */
const UNRESOLVED: RegionProfile = {
  optOutPurposeIds: ["analytics"],
  optOutRegions: ["US"],
};

/** The same site, on a page whose server resolved a region it does not list. */
const ELSEWHERE: RegionProfile = { ...LISTED, region: "DE" };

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

describe("an expired decision that refuses a purpose", () => {
  it.each([
    ["resolved no region", UNRESOLVED],
    ["resolved a region the site does not list", ELSEWHERE],
    ["has no region profile", undefined],
  ] as const)(
    "stays stored on a page that %s, so a later page in a listed opt-out region asks again",
    async (_page, regionProfile) => {
      const memory = memoryStore({ record: decided("reject-all") });
      const first = page(memory.store, { now: 20_000 }, regionProfile);
      await first.initialize();
      await settle();

      expect(evaluation(first)).toEqual(EXPIRED);
      expect(memory.stored()).toEqual({ record: decided("reject-all") });

      const next = page(memory.store, { now: 21_000 }, LISTED);
      await next.initialize();
      await settle();

      expect(evaluation(next)).toEqual(EXPIRED);
      expect(memory.stored()).toEqual({ record: decided("reject-all") });
    },
  );

  it("stays stored when it refuses one purpose and grants another, while one that refuses nothing leaves", async () => {
    const mixed = memoryStore({ record: decided("granular") });
    const granted = memoryStore({ record: decided("accept-all") });
    const mixedPage = page(mixed.store, { now: 20_000 });
    const grantedPage = page(granted.store, { now: 20_000 });
    await mixedPage.initialize();
    await grantedPage.initialize();
    await settle();

    expect(evaluation(mixedPage)).toEqual(EXPIRED);
    expect(mixed.stored()).toEqual({ record: decided("granular") });
    expect(evaluation(grantedPage)).toEqual(EXPIRED);
    expect(granted.stored()).toBeNull();
  });
});
