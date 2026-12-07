import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentRuntimeTransitionEffect,
  type EffectiveAccessPlan,
  type OpenCookieIdKind,
  type OpenCookieOptions,
  type RegionProfileOptions,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// A "no" in a region the profile lists, on a page whose start could not read
// the store. Over an empty store the next page load applies the region's
// default, so a withdrawal stores the objection, as on a page that could read
// and showed that default. In a region the profile does not list, or over a
// stored choice, a withdrawal ends as it does on a page that could read.

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;
const STORAGE_KEY = "opencookie.consent";

const LISTED: RegionProfileOptions = {
  optOutPurposeIds: ["analytics", "advertising"],
  optOutRegions: ["US"],
  region: "US-CA",
};
const NOT_LISTED: RegionProfileOptions = { ...LISTED, region: "DE" };

type Client = ReturnType<typeof createOpenCookie>;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [
        { id: "analytics" },
        { dependsOn: ["analytics"], id: "advertising" },
        { id: "functional" },
      ],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const policySnapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-policy-1",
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
        id: "advertising-script",
        purposeIds: ["advertising"],
        serviceId: "ads",
      },
      {
        access: "optional",
        id: "functional-script",
        purposeIds: ["functional"],
        serviceId: "support-chat",
      },
    ],
    services: [{ id: "ads" }, { id: "metrics" }, { id: "support-chat" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

/** The basis of every allowed resource in a plan. */
function bases(plan: EffectiveAccessPlan): string[] {
  return plan.resources.flatMap((resource) =>
    resource.access === "allowed" ? [resource.basis] : [],
  );
}

interface Page {
  readonly client: Client;
  /** The basis of every allowed resource that a port call carried. */
  readonly portBases: string[];
  readonly setUnreadable: (value: boolean) => void;
}

/** A page on `entries` in the profile's region. */
function openPage(
  entries: Map<string, string>,
  regionProfile: RegionProfileOptions,
): Page {
  const portBases: string[] = [];
  let unreadable = false;
  let sequence = 0;
  const port = (effect: ConsentRuntimeTransitionEffect) => {
    portBases.push(...bases(effect.runtime.effectiveAccess));
    return Promise.resolve();
  };
  const options = {
    broadcast: port,
    consentDurationMs: DAY_MS,
    idGenerator: (kind: OpenCookieIdKind) =>
      `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
    ...runtimePolicy(),
    reconcile: port,
    regionProfile,
    store: createLocalStorageDecisionStore({
      key: STORAGE_KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: {
        getItem: (key) => {
          if (unreadable) throw new Error("The storage cannot be read.");
          return entries.get(key) ?? null;
        },
        removeItem: (key) => {
          entries.delete(key);
        },
        setItem: (key, value) => {
          entries.set(key, value);
        },
      },
    }),
  } satisfies OpenCookieOptions;
  return {
    client: createOpenCookie(options),
    portBases,
    setUnreadable: (value) => {
      unreadable = value;
    },
  };
}

function storedMethod(entries: Map<string, string>): unknown {
  const raw = entries.get(STORAGE_KEY);
  if (raw === undefined) return undefined;
  const state = JSON.parse(raw) as { record?: { method?: unknown } };
  return state.record?.method;
}

function settled(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** Stores `choose`'s choice from an earlier page that could read. */
async function storedBefore(
  entries: Map<string, string>,
  choose: (client: Client) => Promise<unknown>,
) {
  const earlier = openPage(entries, NOT_LISTED);
  await earlier.client.initialize();
  await choose(earlier.client);
  await settled();
  expect(entries.get(STORAGE_KEY)).not.toContain("pendingGrant");
}

/**
 * Starts a page whose start could read the store, or one whose start could
 * not and whose store reads from then on, makes `choose`, and opens the next
 * page load. Returns how each ends.
 */
async function endOf(
  unread: boolean,
  regionProfile: RegionProfileOptions,
  choose: (client: Client) => Promise<{ readonly outcome: string }>,
  seed?: (client: Client) => Promise<unknown>,
) {
  const entries = new Map<string, string>();
  if (seed) await storedBefore(entries, seed);
  const page = openPage(entries, regionProfile);
  page.setUnreadable(unread);
  await page.client.initialize();
  page.setUnreadable(false);
  await settled();
  expect(page.client.getSnapshot().readiness).toBe(
    unread ? "invalid" : "ready",
  );
  const stored = entries.get(STORAGE_KEY);
  const result = await choose(page.client);
  await settled();
  const next = openPage(entries, regionProfile);
  await next.client.initialize();
  await settled();
  return {
    next: {
      defaultRan: next.portBases.includes("opt-out-region"),
      permitted: next.client.getSnapshot().runtime.permittedPurposeIds,
    },
    outcome: result.outcome,
    permitted: page.client.getSnapshot().runtime.permittedPurposeIds,
    storeChanged: entries.get(STORAGE_KEY) !== stored,
    storedMethod: storedMethod(entries),
  };
}

describe("a refusal in a listed region after a start that could not read the store", () => {
  it("over an empty store, a withdrawal stores the objection, as on a page that could read", async () => {
    const withdraw = (client: Client) => client.withdrawConsent();
    const readable = await endOf(false, LISTED, withdraw);
    const unread = await endOf(true, LISTED, withdraw);

    expect(readable).toEqual({
      next: { defaultRan: false, permitted: [] },
      outcome: "committed",
      permitted: [],
      storeChanged: true,
      storedMethod: "reject-all",
    });
    expect(unread).toEqual(readable);
  });

  it("over an empty store, a Reject all and a save with everything off store the objection, as on a page that could read", async () => {
    for (const choose of [
      (client: Client) => client.rejectAll(),
      (client: Client) => client.savePreferences([]),
    ]) {
      const readable = await endOf(false, LISTED, choose);
      const unread = await endOf(true, LISTED, choose);

      expect(readable.outcome).toBe("committed");
      expect(readable.next).toEqual({ defaultRan: false, permitted: [] });
      expect(unread).toEqual(readable);
    }
  });

  it("in a region the profile does not list, a withdrawal over an empty store stores nothing, as on a page that could read", async () => {
    const withdraw = (client: Client) => client.withdrawConsent();
    const readable = await endOf(false, NOT_LISTED, withdraw);
    const unread = await endOf(true, NOT_LISTED, withdraw);

    expect(readable).toEqual({
      next: { defaultRan: false, permitted: [] },
      outcome: "not-applicable",
      permitted: [],
      storeChanged: false,
      storedMethod: undefined,
    });
    expect(unread).toEqual(readable);
  });

  it("over a stored Accept all, a withdrawal withdraws it, as on a page that could read", async () => {
    const withdraw = (client: Client) => client.withdrawConsent();
    const acceptAll = (client: Client) => client.acceptAll();
    const readable = await endOf(false, LISTED, withdraw, acceptAll);
    const unread = await endOf(true, LISTED, withdraw, acceptAll);

    expect(readable.outcome).toBe("committed");
    expect(readable.next).toEqual({ defaultRan: false, permitted: [] });
    expect(unread).toEqual(readable);
  });

  it("over a stored Reject all, a withdrawal leaves the store as it is and the next load runs nothing", async () => {
    const unread = await endOf(
      true,
      LISTED,
      (client) => client.withdrawConsent(),
      (client) => client.rejectAll(),
    );

    expect(unread.storeChanged).toBe(false);
    expect(unread.storedMethod).toBe("reject-all");
    expect(unread.next).toEqual({ defaultRan: false, permitted: [] });
  });
});
