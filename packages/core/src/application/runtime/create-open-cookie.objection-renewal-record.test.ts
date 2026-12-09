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

// A Reject all in a listed opt-out region renews a shorter stored refusal. The
// renewed record is the stored one with new dates and the next revision: it
// keeps the stored consent id and locale unless the page names its own, as any
// changed decision does. Each later repeat renews it again, with one write.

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

/** The origin's Web Storage, kept in memory, counting its writes. */
function memoryStorage() {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    removeItem: (key: string) => {
      entries.delete(key);
    },
    setItem: (key: string, value: string) => {
      storage.writes += 1;
      entries.set(key, value);
    },
    writes: 0,
  };
  return storage;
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

/** Lets every store call the page started settle. */
const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });

/** What a page's options say about the record it writes. */
interface Labels {
  readonly consentId?: string;
  readonly locale?: string;
}

/** One page load at the clock's time, over the visitor's storage. */
async function page(
  storage: Storage,
  clock: { now: number },
  regionProfile: RegionProfile,
  labels: Labels = {},
) {
  const { policySnapshot, resourcePolicy } = runtimePolicy();
  const client = createOpenCookie({
    ...labels,
    consentDurationMs: CONSENT_DURATION,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => clock.now,
    policySnapshot,
    regionProfile,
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

/** A refusal stored for the consent duration on a page that labels it. */
async function labelledRefusal(storage: Storage, clock: { now: number }) {
  await (
    await page(storage, clock, UNLISTED, {
      consentId: "consent-1",
      locale: "de",
    })
  ).rejectAll();
  const first = await storedRecord(storage);
  expect(first).toMatchObject({
    consentId: "consent-1",
    expiresAt: T0 + 180 * DAY,
    locale: "de",
    method: "reject-all",
  });
  return first;
}

describe("a Reject all that renews a refusal in a listed opt-out region", () => {
  it("keeps the stored consent id and locale when the page names neither", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    const first = await labelledRefusal(storage, clock);

    clock.now = T0 + 10 * DAY;
    const repeat = await (await page(storage, clock, LISTED)).rejectAll();
    await settle();

    expect(repeat.outcome).toBe("committed");
    expect(await storedRecord(storage)).toMatchObject({
      consentId: "consent-1",
      decidedAt: T0 + 10 * DAY,
      expiresAt: T0 + 376 * DAY,
      locale: "de",
      method: "reject-all",
      recordId: first.recordId,
      revision: first.revision + 1,
    });
  });

  it("takes the consent id and locale the page names, as a changed decision does", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    const first = await labelledRefusal(storage, clock);

    clock.now = T0 + 10 * DAY;
    const repeat = await (
      await page(storage, clock, LISTED, {
        consentId: "consent-2",
        locale: "fr",
      })
    ).rejectAll();
    await settle();

    expect(repeat.outcome).toBe("committed");
    expect(await storedRecord(storage)).toMatchObject({
      consentId: "consent-2",
      expiresAt: T0 + 376 * DAY,
      locale: "fr",
      recordId: first.recordId,
      revision: first.revision + 1,
    });
  });

  it("renews again on each later repeat, with one write and the next revision each time", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    await (await page(storage, clock, LISTED)).rejectAll();
    const first = await storedRecord(storage);
    expect(first.expiresAt).toBe(T0 + 366 * DAY);

    for (const day of [1, 2]) {
      clock.now = T0 + day * DAY;
      const client = await page(storage, clock, LISTED);
      const writes = storage.writes;
      const repeat = await client.rejectAll();
      await settle();

      expect(repeat.outcome).toBe("committed");
      expect(storage.writes).toBe(writes + 1);
      expect(await storedRecord(storage)).toMatchObject({
        decidedAt: T0 + day * DAY,
        expiresAt: T0 + (366 + day) * DAY,
        recordId: first.recordId,
        revision: first.revision + day,
      });
    }
  });
});
