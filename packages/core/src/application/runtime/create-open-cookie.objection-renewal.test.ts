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

// A refusal can already be stored with a shorter life than a listed region
// gives an objection: one made where the region is not listed, or one an
// earlier version stored for the consent duration. A Reject all in a listed
// region over such a refusal renews the objection, so it lasts 366 days from
// then. A refusal that already lasts that long is left as it is, and outside a
// listed region a repeated Reject all still writes nothing.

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

/** One page load at the clock's time, over the visitor's storage. */
async function page(
  storage: Storage,
  clock: { now: number },
  regionProfile?: RegionProfile,
) {
  const { policySnapshot, resourcePolicy } = runtimePolicy();
  const client = createOpenCookie({
    consentDurationMs: CONSENT_DURATION,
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

function evaluation(client: Awaited<ReturnType<typeof page>>) {
  const { runtime } = client.getSnapshot();
  return {
    permittedPurposeIds: runtime.permittedPurposeIds,
    prompt:
      runtime.policyReconciliation?.prompt ?? runtime.consentEvaluation.prompt,
    status: runtime.consentEvaluation.status,
  };
}

const KEPT = { permittedPurposeIds: [], prompt: false, status: "active" };
const ASKED = { permittedPurposeIds: [], prompt: true, status: "expired" };

describe("a Reject all repeated in a listed opt-out region", () => {
  it("renews a refusal made outside a listed region, so it lasts 366 days from the repeat", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    await (await page(storage, clock, UNLISTED)).rejectAll();
    expect((await storedRecord(storage)).expiresAt).toBe(T0 + 180 * DAY);

    clock.now = T0 + 10 * DAY;
    const repeat = await (await page(storage, clock, LISTED)).rejectAll();
    await settle();

    expect(repeat.outcome).toBe("committed");
    const record = await storedRecord(storage);
    expect(record.method).toBe("reject-all");
    expect(record.expiresAt).toBe(T0 + 376 * DAY);

    clock.now = T0 + 376 * DAY - 1;
    expect(evaluation(await page(storage, clock, LISTED))).toEqual(KEPT);
    clock.now = T0 + 376 * DAY;
    expect(evaluation(await page(storage, clock, LISTED))).toEqual(ASKED);
  });

  it("renews a refusal stored for the consent duration in a region now listed", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    await (await page(storage, clock)).rejectAll();
    expect((await storedRecord(storage)).expiresAt).toBe(T0 + 180 * DAY);

    clock.now = T0 + 179 * DAY;
    const repeat = await (await page(storage, clock, LISTED)).rejectAll();
    await settle();

    expect(repeat.outcome).toBe("committed");
    expect((await storedRecord(storage)).expiresAt).toBe(T0 + 545 * DAY);
  });

  it("leaves a refusal that already lasts 366 days from the repeat as it is, and writes nothing", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    await (await page(storage, clock, LISTED)).rejectAll();
    const first = await storedRecord(storage);
    expect(first.expiresAt).toBe(T0 + 366 * DAY);

    const client = await page(storage, clock, LISTED);
    const writes = storage.writes;
    const repeat = await client.rejectAll();
    await settle();

    expect(repeat.outcome).toBe("unchanged");
    expect(storage.writes).toBe(writes);
    expect(await storedRecord(storage)).toEqual(first);
  });

  it("writes nothing for a repeated Reject all outside a listed region, as before", async () => {
    const storage = memoryStorage();
    const clock = { now: T0 };
    await (await page(storage, clock, UNLISTED)).rejectAll();
    const first = await storedRecord(storage);

    clock.now = T0 + 10 * DAY;
    const client = await page(storage, clock, UNLISTED);
    const writes = storage.writes;
    const repeat = await client.rejectAll();
    await settle();

    expect(repeat.outcome).toBe("unchanged");
    expect(storage.writes).toBe(writes);
    expect(await storedRecord(storage)).toEqual(first);
  });
});
