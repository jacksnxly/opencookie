import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type PolicyPurposeDefinition,
} from "../../index.js";

// After a start that could not read the store, a save that turns one purpose
// off and another on reads the store first. It saves what the visitor turned
// off over the decision it finds there and keeps off each purpose that
// decision does not grant, since the page could not check it: a "no" never
// becomes a "yes". With nothing found there, the save is saved as chosen.
// Saving again, or retrying a save that could not be written, is the visitor
// saying so again, and is saved as chosen once the store reads.

const KEY = "opencookie.consent";

type Client = ReturnType<typeof tab>["client"];

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const flush = async () => {
  for (let turn = 0; turn < 4; turn += 1) await delay(0);
};

function purpose(id: string, label: string): PolicyPurposeDefinition {
  return {
    dataCategoryIds: ["usage-event"],
    disclosure: `${label} for this site.`,
    id,
    label,
    operationIds: ["aggregate-measurement"],
    providerIds: ["site-operator"],
    recipientIds: ["site-operator"],
    retentionIds: ["session"],
  };
}

/** A tab on `storage`; its broadcasts never settle when `stalls` is set. */
function tab(name: string, storage: Map<string, string>, stalls = false) {
  let unreadable = false;
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      purpose("analytics", "Analytics"),
      purpose("marketing", "Marketing"),
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: [
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "measurement-service",
      },
      {
        access: "optional",
        id: "marketing-script",
        purposeIds: ["marketing"],
        serviceId: "advertising-service",
      },
    ],
    services: [{ id: "measurement-service" }, { id: "advertising-service" }],
  });
  if (!resourcePolicy.ok) {
    throw new Error("Test resource policy must be valid.");
  }
  let sequence = 0;
  const client = createOpenCookie({
    broadcast: () =>
      stalls ? new Promise<void>(() => undefined) : Promise.resolve(),
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => 1_700_000_000_000,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: "policy-1",
    }),
    reconcile: () => Promise.resolve(),
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: createLocalStorageDecisionStore({
      key: KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: {
        getItem: (key) => {
          if (unreadable) throw new Error("The storage cannot be read.");
          return storage.get(key) ?? null;
        },
        removeItem: (key) => {
          storage.delete(key);
        },
        setItem: (key, value) => {
          storage.set(key, value);
        },
      },
    }),
  });
  return {
    client,
    setUnreadable: (value: boolean) => {
      unreadable = value;
    },
  };
}

/** A page that stores a choice and confirms it. */
async function stored(
  storage: Map<string, string>,
  choose: (client: Client) => Promise<unknown>,
) {
  const earlier = tab("earlier", storage);
  await earlier.client.initialize();
  await choose(earlier.client);
  await flush();
  expect(storage.get(KEY)).not.toContain("pendingGrant");
}

/** A tab that stages a save with only Analytics on and is left before it is confirmed. */
async function halfSavedAnalyticsOnly(storage: Map<string, string>) {
  const stager = tab("stager", storage, true);
  await stager.client.initialize();
  void stager.client.savePreferences(["analytics"]);
  await flush();
  expect(storage.get(KEY)).toContain("pendingGrant");
}

/** A page whose start reads the store, or cannot; reads work afterwards. */
async function start(storage: Map<string, string>, readable: boolean) {
  const page = tab("page", storage);
  page.setUnreadable(!readable);
  await page.client.initialize();
  expect(page.client.getSnapshot().readiness).toBe(
    readable ? "ready" : "invalid",
  );
  page.setUnreadable(false);
  return page;
}

/** What the next page load reads and permits. */
async function nextPageLoad(storage: Map<string, string>) {
  const next = tab("next", storage);
  await next.client.initialize();
  await flush();
  const snapshot = next.client.getSnapshot();
  return {
    method: snapshot.record?.method,
    permitted: snapshot.runtime.permittedPurposeIds,
    withdrawn: snapshot.record?.withdrawnAt !== undefined,
  };
}

/** The outcome, or "still waiting" when it has not settled within a second. */
const settled = (result: Promise<{ outcome: string }>) =>
  Promise.race([
    result.then((value) => value.outcome),
    delay(1_000).then(() => "still waiting"),
  ]);

const analyticsOnly = (storage: Map<string, string>) =>
  stored(storage, (client) => client.savePreferences(["analytics"]));

describe("a save that turns one purpose off and another on after a start that could not read the store", () => {
  it("over a stored save with only Analytics on, saves Analytics off and keeps Marketing off", async () => {
    const storage = new Map<string, string>();
    await analyticsOnly(storage);
    const before = storage.get(KEY);
    const page = await start(storage, false);

    await expect(
      settled(page.client.savePreferences(["marketing"])),
    ).resolves.toBe("committed");
    await flush();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).not.toBe(before);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "granular",
      permitted: [],
      withdrawn: false,
    });
  });

  it("over a save with only Analytics on that another tab left half-saved, saves Analytics off and the staged save never completes", async () => {
    const storage = new Map<string, string>();
    await halfSavedAnalyticsOnly(storage);
    const page = await start(storage, false);

    await expect(
      settled(page.client.savePreferences(["marketing"])),
    ).resolves.toBe("committed");
    await flush();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).not.toContain("pendingGrant");
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "granular",
      permitted: [],
      withdrawn: false,
    });
  });

  it("that keeps Analytics on and turns Marketing on over a stored save with only Analytics on, keeps Marketing off and changes nothing stored", async () => {
    const storage = new Map<string, string>();
    await analyticsOnly(storage);
    const before = storage.get(KEY);
    const page = await start(storage, false);

    // It permits Analytics on a page that permitted nothing, so it counts
    // only after its read back, as any such save does.
    await expect(
      settled(page.client.savePreferences(["analytics", "marketing"])),
    ).resolves.toBe("committed");
    await flush();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(storage.get(KEY)).toBe(before);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "granular",
      permitted: ["analytics"],
      withdrawn: false,
    });
  });

  it("over an empty store, is saved as chosen", async () => {
    const storage = new Map<string, string>();
    const page = await start(storage, false);

    await expect(
      settled(page.client.savePreferences(["marketing"])),
    ).resolves.toBe("committed");
    await flush();

    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "granular",
      permitted: ["marketing"],
      withdrawn: false,
    });
  });

  it("whose read fails again, saves nothing and permits nothing; saving it again once the store reads saves it as chosen", async () => {
    const storage = new Map<string, string>();
    await analyticsOnly(storage);
    const before = storage.get(KEY);
    const page = await start(storage, false);
    page.setUnreadable(true);

    await expect(
      settled(page.client.savePreferences(["marketing"])),
    ).resolves.not.toBe("committed");
    await flush();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).toBe(before);
    page.setUnreadable(false);
    await expect(
      settled(page.client.savePreferences(["marketing"])),
    ).resolves.toBe("committed");
    await flush();
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "granular",
      permitted: ["marketing"],
      withdrawn: false,
    });
  });
});
