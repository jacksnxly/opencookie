import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type OpenCookieOptions,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// In a region the profile lists as opt-out, a choice that grants nothing is
// the visitor's objection: Reject all, a granular save that grants no
// purpose, or a withdrawal while the region's default runs. It lasts 366
// days, so at least 12 months in any year, or the consent duration when that
// is longer. Then the page asks again, with nothing running until the visitor
// answers. A choice that grants a purpose keeps the consent duration in every
// region, and so does an objection outside a listed region.

const DAY = 86_400_000;
const T0 = 1_700_000_000_000;
const KEY = "opencookie.consent";
const CONSENT_DURATION = 180 * DAY;

type RegionProfile = NonNullable<OpenCookieOptions["regionProfile"]>;

/** A visitor in California, a region the site lists as opt-out. */
const LISTED: RegionProfile = {
  optOutPurposeIds: ["analytics", "marketing"],
  optOutRegions: ["US"],
  region: "US-CA",
};

/** A visitor in Germany, a region the site does not list. */
const UNLISTED: RegionProfile = { ...LISTED, region: "DE" };

/** The origin's Web Storage, kept in memory so pages of one visitor share it. */
function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    removeItem: (key: string) => {
      entries.delete(key);
    },
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
  };
}

type Storage = ReturnType<typeof memoryStorage>;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "marketing" }],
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
        id: "marketing-pixel",
        purposeIds: ["marketing"],
        serviceId: "ads",
      },
    ],
    services: [{ id: "ads" }, { id: "metrics" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

let sequence = 0;

/** One page load at the clock's time, over the visitor's storage. */
async function page(
  storage: Storage,
  clock: { now: number },
  regionProfile?: RegionProfile,
  consentDurationMs = CONSENT_DURATION,
) {
  const { policySnapshot, resourcePolicy } = runtimePolicy();
  const client = createOpenCookie({
    consentDurationMs,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => clock.now,
    policySnapshot,
    ...(regionProfile === undefined ? {} : { regionProfile }),
    resourcePolicy,
    store: createLocalStorageDecisionStore({
      key: KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage,
    }),
  });
  await client.initialize();
  await settle();
  return client;
}

type Client = Awaited<ReturnType<typeof page>>;

function evaluation(client: Client) {
  const { runtime } = client.getSnapshot();
  return {
    permittedPurposeIds: runtime.permittedPurposeIds,
    prompt:
      runtime.policyReconciliation?.prompt ?? runtime.consentEvaluation.prompt,
    status: runtime.consentEvaluation.status,
  };
}

/** The record the visitor's storage holds now, read as a new page reads it. */
async function storedRecord(storage: Storage) {
  const read = await createLocalStorageDecisionStore({
    key: KEY,
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage,
  }).read();
  if (read.status !== "stored") throw new Error(`Store read ${read.status}.`);
  const { record } = read.state;
  if (record === undefined) throw new Error("The store holds no record.");
  return record;
}

/** Lets every store call the page started settle. */
const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });

const KEPT = { permittedPurposeIds: [], prompt: false, status: "active" };
const ASKED = { permittedPurposeIds: [], prompt: true, status: "expired" };

describe("an objection in a region the profile lists as opt-out", () => {
  it("lasts 366 days when the consent duration is shorter, then the page asks with nothing running", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    const deciding = await page(storage, clock, LISTED);
    await deciding.rejectAll();
    await settle();

    expect(await storedRecord(storage)).toMatchObject({
      decidedAt: T0,
      expiresAt: T0 + 366 * DAY,
      method: "reject-all",
    });

    clock.now = T0 + 366 * DAY - 1;
    expect(evaluation(await page(storage, clock, LISTED))).toEqual(KEPT);

    clock.now = T0 + 366 * DAY;
    expect(evaluation(await page(storage, clock, LISTED))).toEqual(ASKED);
    expect(await storedRecord(storage)).toMatchObject({
      expiresAt: T0 + 366 * DAY,
      method: "reject-all",
    });
  });

  it("lasts 366 days for a granular save that grants no purpose", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    const deciding = await page(storage, clock, LISTED);
    await deciding.savePreferences([]);
    await settle();

    expect(await storedRecord(storage)).toMatchObject({
      expiresAt: T0 + 366 * DAY,
      method: "granular",
    });

    clock.now = T0 + 366 * DAY - 1;
    expect(evaluation(await page(storage, clock, LISTED))).toEqual(KEPT);
  });

  it("lasts 366 days when the visitor withdraws while the region's default runs", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    const deciding = await page(storage, clock, LISTED);
    expect(evaluation(deciding)).toMatchObject({
      permittedPurposeIds: ["analytics", "marketing"],
      status: "first-visit",
    });

    await deciding.withdrawConsent();
    await settle();

    expect(evaluation(deciding).permittedPurposeIds).toEqual([]);
    expect(await storedRecord(storage)).toMatchObject({
      expiresAt: T0 + 366 * DAY,
      method: "reject-all",
    });
  });

  it("keeps a consent duration longer than 366 days", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    const deciding = await page(storage, clock, LISTED, 400 * DAY);
    await deciding.rejectAll();
    await settle();

    expect((await storedRecord(storage)).expiresAt).toBe(T0 + 400 * DAY);
  });
});

describe("a choice that grants a purpose in a listed opt-out region", () => {
  it.each([
    ["Accept all", (client: Client) => client.acceptAll()],
    [
      "a granular save that grants one of the two purposes",
      (client: Client) => client.savePreferences(["analytics"]),
    ],
  ] as const)("keeps the consent duration for %s", async (_, choose) => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    await choose(await page(storage, clock, LISTED));
    await settle();

    expect((await storedRecord(storage)).expiresAt).toBe(T0 + CONSENT_DURATION);

    clock.now = T0 + CONSENT_DURATION;
    expect(evaluation(await page(storage, clock, LISTED))).toEqual(ASKED);
  });
});

describe("an objection outside a listed opt-out region", () => {
  it.each([
    ["a region the profile does not list", UNLISTED],
    ["a client without a region profile", undefined],
  ] as const)("keeps the consent duration for %s", async (_, profile) => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    const deciding = await page(storage, clock, profile);
    await deciding.rejectAll();
    await settle();

    expect((await storedRecord(storage)).expiresAt).toBe(T0 + CONSENT_DURATION);
  });
});
