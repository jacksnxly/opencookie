import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";

// A client whose start could not read the store does not know what is stored.
// A refusal it makes only restricts, so it reads the store first and saves
// over whatever is there: a half-saved grant another page left staged, or a
// stored grant the failed read hid. The next page load keeps the refusal. A
// grant made there still never overwrites a stored decision it could not see.

const KEY = "opencookie.consent";

const flush = async () => {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

function tab(name: string, storage: Map<string, string>) {
  const holds: { broadcast?: Promise<void> } = {};
  let unreadable = false;
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Understand aggregate site usage.",
        id: "analytics",
        label: "Analytics",
        operationIds: ["aggregate-measurement"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["session"],
      },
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
    ],
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) {
    throw new Error("Test resource policy must be valid.");
  }
  let sequence = 0;
  const client = createOpenCookie({
    broadcast: () => holds.broadcast ?? Promise.resolve(),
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
    holds,
    setUnreadable: (value: boolean) => {
      unreadable = value;
    },
  };
}

/** A page that accepts while the site's broadcast never settles, so its grant stays staged. */
async function stageHalfSavedAccept(storage: Map<string, string>) {
  const earlier = tab("earlier", storage);
  earlier.holds.broadcast = new Promise<void>(() => undefined);
  await earlier.client.initialize();
  void earlier.client.acceptAll();
  await flush();
  expect(storage.get(KEY)).toContain("pendingGrant");
}

/** A page that stores a choice and confirms it. */
async function storeChoice(
  storage: Map<string, string>,
  choose: (client: ReturnType<typeof tab>["client"]) => Promise<unknown>,
) {
  const earlier = tab("earlier", storage);
  await earlier.client.initialize();
  await choose(earlier.client);
  await flush();
  expect(storage.get(KEY)).not.toContain("pendingGrant");
}

/** A client whose start could not read the store; reads work again afterwards. */
async function unreadStart(storage: Map<string, string>) {
  const later = tab("later", storage);
  later.setUnreadable(true);
  await later.client.initialize();
  expect(later.client.getSnapshot().readiness).toBe("invalid");
  later.setUnreadable(false);
  return later;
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
  };
}

describe("a refusal made as the first choice after a start that could not read the store", () => {
  it("saves a Reject all over a half-saved Accept all, and the next page load keeps the refusal", async () => {
    const storage = new Map<string, string>();
    await stageHalfSavedAccept(storage);
    const later = await unreadStart(storage);

    const result = await later.client.rejectAll();
    await flush();

    expect(result.outcome).toBe("committed");
    const snapshot = later.client.getSnapshot();
    expect(snapshot.record?.method).toBe("reject-all");
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).toContain("reject-all");
    expect(storage.get(KEY)).not.toContain("pendingGrant");
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "reject-all",
      permitted: [],
    });
  });

  it("saves a save with every purpose off over a half-saved Accept all", async () => {
    const storage = new Map<string, string>();
    await stageHalfSavedAccept(storage);
    const later = await unreadStart(storage);

    const result = await later.client.savePreferences([]);
    await flush();

    expect(result.outcome).toBe("committed");
    expect(later.client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
    expect(storage.get(KEY)).not.toContain("pendingGrant");
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "granular",
      permitted: [],
    });
  });

  it("saves a Reject all over a stored Accept all that the failed read hid", async () => {
    const storage = new Map<string, string>();
    await storeChoice(storage, (client) => client.acceptAll());
    const later = await unreadStart(storage);

    const result = await later.client.rejectAll();
    await flush();

    expect(result.outcome).toBe("committed");
    expect(later.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "reject-all",
      permitted: [],
    });
  });

  it("finds a stored refusal unchanged and writes nothing", async () => {
    const storage = new Map<string, string>();
    await storeChoice(storage, (client) => client.rejectAll());
    const stored = storage.get(KEY);
    const later = await unreadStart(storage);

    const result = await later.client.rejectAll();
    await flush();

    expect(result.outcome).toBe("unchanged");
    expect(later.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).toBe(stored);
  });

  it("still never lets an Accept all overwrite a stored refusal it could not see", async () => {
    const storage = new Map<string, string>();
    await storeChoice(storage, (client) => client.rejectAll());
    const stored = storage.get(KEY);
    const later = await unreadStart(storage);

    await later.client.acceptAll();
    await flush();

    expect(storage.get(KEY)).toBe(stored);
    expect(later.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "reject-all",
      permitted: [],
    });
  });
});
