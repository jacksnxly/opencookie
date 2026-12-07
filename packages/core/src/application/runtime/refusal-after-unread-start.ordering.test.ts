import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";

// A refusal made after a start that could not read the store reads the store
// first. It clears a grant another page staged over a stored refusal, and
// choices made while it reads wait for it, as they wait for a refusal on a
// page that could read. A withdrawal there does not read, so a grant after
// it still never overwrites a stored decision the page could not see.

const KEY = "opencookie.consent";

const flush = async () => {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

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

/** A page that accepts over what is stored while its broadcast never settles, so the grant stays staged. */
async function stageAcceptOverStored(storage: Map<string, string>) {
  const stager = tab("stager", storage);
  stager.holds.broadcast = new Promise<void>(() => undefined);
  await stager.client.initialize();
  void stager.client.acceptAll();
  await flush();
  expect(storage.get(KEY)).toContain("pendingGrant");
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

const outcomes = (
  results: readonly PromiseSettledResult<{ outcome: string }>[],
) =>
  results.map((result) =>
    result.status === "fulfilled"
      ? result.value.outcome
      : `rejected: ${String(result.reason)}`,
  );

describe("a refusal after a start that could not read the store", () => {
  it("clears an Accept all another page staged over a stored refusal, and the next page load keeps the refusal", async () => {
    const storage = new Map<string, string>();
    await storeChoice(storage, (client) => client.rejectAll());
    await stageAcceptOverStored(storage);
    const later = await unreadStart(storage);

    const result = await later.client.rejectAll();
    await flush();

    expect(result.outcome).toBe("committed");
    expect(later.client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
    expect(storage.get(KEY)).toContain("reject-all");
    expect(storage.get(KEY)).not.toContain("pendingGrant");
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "reject-all",
      permitted: [],
    });
  });

  it("clears an Accept all staged over a stored save with every purpose off", async () => {
    const storage = new Map<string, string>();
    await storeChoice(storage, (client) => client.savePreferences([]));
    await stageAcceptOverStored(storage);
    const later = await unreadStart(storage);

    const result = await later.client.savePreferences([]);
    await flush();

    expect(result.outcome).toBe("committed");
    expect(storage.get(KEY)).not.toContain("pendingGrant");
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "granular",
      permitted: [],
    });
  });

  it("settles two Reject all calls in a row while the store answers slowly", async () => {
    const storage = new Map<string, string>();
    const later = await unreadStart(storage, 5);

    const results = await Promise.allSettled([
      later.client.rejectAll(),
      later.client.rejectAll(),
    ]);
    await settle();

    expect(outcomes(results)).toEqual(["committed", "unchanged"]);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "reject-all",
      permitted: [],
    });
  });

  it("saves a Reject all that a withdrawal follows at once while the store answers slowly", async () => {
    const storage = new Map<string, string>();
    const later = await unreadStart(storage, 5);

    const results = await Promise.allSettled([
      later.client.rejectAll(),
      later.client.withdrawConsent(),
    ]);
    await settle();

    expect(outcomes(results)).toEqual(["committed", "unchanged"]);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "reject-all",
      permitted: [],
    });
  });

  it("saves a Reject all before an Accept all made in the same turn, and the newer Accept all wins", async () => {
    const storage = new Map<string, string>();
    const later = await unreadStart(storage);

    const results = await Promise.allSettled([
      later.client.rejectAll(),
      later.client.acceptAll(),
    ]);
    await settle();

    expect(outcomes(results)).toEqual(["committed", "committed"]);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "accept-all",
      permitted: ["analytics"],
    });
  });

  it("does not read for a withdrawal, so an Accept all after it never overwrites a stored refusal the page could not see", async () => {
    const storage = new Map<string, string>();
    await storeChoice(storage, (client) => client.rejectAll());
    const stored = storage.get(KEY);
    const later = await unreadStart(storage);

    const withdrawal = await later.client.withdrawConsent();
    await later.client.acceptAll();
    await flush();

    expect(withdrawal.outcome).toBe("not-applicable");
    expect(storage.get(KEY)).toBe(stored);
    expect(later.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    await expect(nextPageLoad(storage)).resolves.toEqual({
      method: "reject-all",
      permitted: [],
    });
  });
});
