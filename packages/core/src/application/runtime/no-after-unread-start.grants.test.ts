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

// After a start that could not read the store, a save that turns on a
// purpose the stored decision does not grant is a grant, and a grant never
// overwrites a stored decision the page could not see: the save reads the
// store like a "no" does, but is not saved over a stored refusal.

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

/** A tab on `storage`. */
function tab(name: string, storage: Map<string, string>) {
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
    broadcast: () => Promise.resolve(),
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

describe("a save that turns a purpose on after a start that could not read the store", () => {
  it("is not saved over a stored Reject all, and the next page load permits nothing", async () => {
    const storage = new Map<string, string>();
    await stored(storage, (client) => client.rejectAll());
    const before = storage.get(KEY);
    const page = await start(storage, false);

    await expect(
      settled(page.client.savePreferences(["analytics"])),
    ).resolves.not.toBe("committed");
    await flush();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).toBe(before);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "reject-all",
      permitted: [],
      withdrawn: false,
    });
  });

  it("is not saved over a stored save with Analytics on when it also turns Marketing on", async () => {
    const storage = new Map<string, string>();
    await stored(storage, (client) => client.savePreferences(["analytics"]));
    const before = storage.get(KEY);
    const page = await start(storage, false);

    await expect(
      settled(page.client.savePreferences(["analytics", "marketing"])),
    ).resolves.not.toBe("committed");
    await flush();

    expect(storage.get(KEY)).toBe(before);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "granular",
      permitted: ["analytics"],
      withdrawn: false,
    });
  });
});
