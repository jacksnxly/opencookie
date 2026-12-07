import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";

// A client whose start could not read the store (its storage failed then)
// holds no state of its own. When it later adopts what is stored, it takes
// that over as its start would have: a half-saved grant (staged, never
// committed, because the page that chose it was left first) is resumed and
// completes, and a record from a policy version it has no history for is
// held, so a new choice saves over it. Once it has read the store, another
// tab's half-saved grant is left to that tab, as before.

const KEY = "opencookie.consent";

function gate() {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

const flush = async () => {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

// Resolves with "hung" when the promise has not settled after a few turns.
const withinTurns = async <Value>(promise: Promise<Value>) => {
  const outcome = await Promise.race([
    promise,
    new Promise<"hung">((resolve) => {
      setTimeout(() => {
        resolve("hung");
      }, 100);
    }),
  ]);
  return outcome;
};

function tab(
  name: string,
  storage: Map<string, string>,
  policyVersion = "policy-1",
) {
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
      policyVersion,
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

/** A client whose start could not read the store; reads work again afterwards. */
async function unreadStart(
  storage: Map<string, string>,
  policyVersion?: string,
) {
  const later = tab("later", storage, policyVersion);
  later.setUnreadable(true);
  await later.client.initialize();
  expect(later.client.getSnapshot().readiness).toBe("invalid");
  later.setUnreadable(false);
  return later;
}

describe("adopting after a start that could not read the store", () => {
  it("takes over a half-saved grant as a start does: it completes and is stored", async () => {
    const storage = new Map<string, string>();
    await stageHalfSavedAccept(storage);
    const later = await unreadStart(storage);

    await expect(later.client.adoptStoredDecision()).resolves.toBe("adopted");
    await flush();

    const snapshot = later.client.getSnapshot();
    expect(snapshot.readiness).toBe("ready");
    expect(snapshot.record?.method).toBe("accept-all");
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.runtime.permittedPurposeIds).toEqual(["analytics"]);
    expect(storage.get(KEY)).toContain("accept-all");
    expect(storage.get(KEY)).not.toContain("pendingGrant");
  });

  it("answers without waiting for the site's ports, and permits nothing before the taken-over grant's broadcast", async () => {
    const storage = new Map<string, string>();
    await stageHalfSavedAccept(storage);
    const later = await unreadStart(storage);
    const broadcast = gate();
    later.holds.broadcast = broadcast.held;

    await expect(withinTurns(later.client.adoptStoredDecision())).resolves.toBe(
      "adopted",
    );
    const waiting = later.client.getSnapshot();
    expect(waiting.pendingGrant?.phase).toBe("broadcast");
    expect(waiting.runtime.permittedPurposeIds).toEqual([]);

    broadcast.release();
    await flush();
    const settled = later.client.getSnapshot();
    expect(settled.lastPersistenceStatus).toBe("confirmed");
    expect(settled.runtime.permittedPurposeIds).toEqual(["analytics"]);
  });

  it("saves a refusal made after it took over a half-saved grant", async () => {
    const storage = new Map<string, string>();
    await stageHalfSavedAccept(storage);
    const later = await unreadStart(storage);
    await later.client.adoptStoredDecision();
    await flush();

    await later.client.rejectAll();
    await flush();

    const snapshot = later.client.getSnapshot();
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.record?.method).toBe("reject-all");
    expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).toContain("reject-all");
    expect(storage.get(KEY)).not.toContain("pendingGrant");
  });

  it("holds a record from a policy version it has no history for, as a start does, and saves a new choice over it", async () => {
    const storage = new Map<string, string>();
    const earlier = tab("earlier", storage, "policy-0");
    await earlier.client.initialize();
    await earlier.client.rejectAll();
    const later = await unreadStart(storage);

    await expect(later.client.adoptStoredDecision()).resolves.toBe("adopted");
    const held = later.client.getSnapshot();
    expect(held.readiness).toBe("ready");
    expect(held.record?.method).toBe("reject-all");
    expect(held.runtime.permittedPurposeIds).toEqual([]);

    await later.client.acceptAll();
    await flush();

    const snapshot = later.client.getSnapshot();
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.record?.method).toBe("accept-all");
    expect(storage.get(KEY)).toContain("accept-all");
  });
});

describe("adopting after a start that read the store", () => {
  it("leaves another tab's half-saved grant to that tab", async () => {
    const storage = new Map<string, string>();
    const reader = tab("reader", storage);
    await reader.client.initialize();
    expect(reader.client.getSnapshot().readiness).toBe("ready");
    await stageHalfSavedAccept(storage);

    await expect(reader.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    await flush();

    const snapshot = reader.client.getSnapshot();
    expect(snapshot.record).toBeUndefined();
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).toContain("pendingGrant");
  });

  it("leaves it to that tab once a choice has been made after an unread start", async () => {
    const storage = new Map<string, string>();
    const later = await unreadStart(storage);
    await later.client.rejectAll();
    await flush();
    expect(later.client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
    await stageHalfSavedAccept(storage);

    await expect(later.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    await flush();

    const snapshot = later.client.getSnapshot();
    expect(snapshot.record?.method).toBe("reject-all");
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).toContain("pendingGrant");
  });

  it("leaves it to that tab once a read after an unread start has succeeded", async () => {
    const storage = new Map<string, string>();
    const later = await unreadStart(storage);
    await expect(later.client.adoptStoredDecision()).resolves.toBe("unchanged");
    await stageHalfSavedAccept(storage);

    await expect(later.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    await flush();

    const snapshot = later.client.getSnapshot();
    expect(snapshot.record).toBeUndefined();
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).toContain("pendingGrant");
  });
});

describe("adopting after a start that could not read the store, in its other cases", () => {
  it("takes over a restore left waiting for its broadcast, and shows the stored choice while it waits", async () => {
    const storage = new Map<string, string>();
    const first = tab("first", storage);
    await first.client.initialize();
    await first.client.acceptAll();
    await flush();
    const returning = tab("returning", storage);
    returning.holds.broadcast = new Promise<void>(() => undefined);
    void returning.client.initialize();
    await flush();
    expect(storage.get(KEY)).toContain('"kind":"restore"');
    const later = await unreadStart(storage);
    const broadcast = gate();
    later.holds.broadcast = broadcast.held;

    await expect(withinTurns(later.client.adoptStoredDecision())).resolves.toBe(
      "adopted",
    );
    const waiting = later.client.getSnapshot();
    expect(waiting.record?.method).toBe("accept-all");
    expect(waiting.pendingGrant?.phase).toBe("broadcast");
    expect(waiting.runtime.permittedPurposeIds).toEqual([]);

    broadcast.release();
    await flush();
    const settled = later.client.getSnapshot();
    expect(settled.lastPersistenceStatus).toBe("confirmed");
    expect(settled.runtime.permittedPurposeIds).toEqual(["analytics"]);
    expect(storage.get(KEY)).not.toContain("pendingGrant");
  });

  it("stays in that window while an adoption cannot read the store either, and takes over once one can", async () => {
    const storage = new Map<string, string>();
    await stageHalfSavedAccept(storage);
    const later = await unreadStart(storage);
    later.setUnreadable(true);
    await expect(later.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    later.setUnreadable(false);

    await expect(later.client.adoptStoredDecision()).resolves.toBe("adopted");
    await flush();

    const snapshot = later.client.getSnapshot();
    expect(snapshot.readiness).toBe("ready");
    expect(snapshot.record?.method).toBe("accept-all");
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(storage.get(KEY)).not.toContain("pendingGrant");
  });

  it("leaves another tab's half-saved grant to that tab when a choice came before its start's read, which failed", async () => {
    const storage = new Map<string, string>();
    const read = storage.get.bind(storage);
    let failures = 1;
    storage.get = (key: string) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("The storage cannot be read.");
      }
      return read(key);
    };
    const later = tab("later", storage);
    await later.client.rejectAll();
    await flush();
    expect(failures).toBe(0);
    expect(later.client.getSnapshot().record?.method).toBe("reject-all");
    await stageHalfSavedAccept(storage);

    await expect(later.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    await flush();

    const snapshot = later.client.getSnapshot();
    expect(snapshot.record?.method).toBe("reject-all");
    expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).toContain("pendingGrant");
  });
});
