import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";

// A refusal made after a start that could not read the store clears a grant
// another tab staged over a stored refusal. When that tab's broadcast settles
// afterwards, its grant is not activated: the newer refusal stays, in that
// tab and on the next page load.

const KEY = "opencookie.consent";

const flush = async () => {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

function tab(name: string, storage: Map<string, string>, readDelayMs = 0) {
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
  const builtIn = createLocalStorageDecisionStore({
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
  });
  // A store the site supplies, whose reads answer a few milliseconds later.
  const store =
    readDelayMs === 0
      ? builtIn
      : {
          ...builtIn,
          read: async () => {
            await new Promise((resolve) => setTimeout(resolve, readDelayMs));
            return builtIn.read();
          },
        };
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
    store,
  });
  return {
    client,
    holds,
    setUnreadable: (value: boolean) => {
      unreadable = value;
    },
  };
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
async function unreadStart(storage: Map<string, string>, readDelayMs = 0) {
  const later = tab("later", storage, readDelayMs);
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

describe("a grant another tab staged over a stored refusal, cleared by a refusal after an unread start", () => {
  it("is not activated when that tab's broadcast settles: the tab ends with the refusal, and the next page load keeps it", async () => {
    const storage = new Map<string, string>();
    await storeChoice(storage, (client) => client.rejectAll());
    const stager = tab("stager", storage);
    let release: () => void = () => undefined;
    stager.holds.broadcast = new Promise<void>((resolve) => {
      release = () => {
        resolve();
      };
    });
    await stager.client.initialize();
    const staged = stager.client.acceptAll();
    await flush();
    expect(storage.get(KEY)).toContain("pendingGrant");
    const later = await unreadStart(storage);

    await expect(later.client.rejectAll()).resolves.toMatchObject({
      outcome: "committed",
    });
    release();

    await expect(staged).resolves.toMatchObject({ outcome: "invalidated" });
    await flush();
    expect(stager.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).not.toContain("pendingGrant");
    expect(storage.get(KEY)).not.toContain('"accept-all"');
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "reject-all",
      permitted: [],
    });
  });
});
