import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentDomainEvent,
  type DecisionStore,
} from "../../index.js";

// Adoption reads the store, and the read can be slow. A decision this tab makes
// while the read is out wins: the old read is never installed over it. And a
// stored decision is judged at the current time, so one that expired while the
// tab was in the background is adopted as expired, never as current.

// A store whose read takes what is stored when it is called and answers later,
// as a slow or remote store would.
function slowReads<Store extends DecisionStore>(
  reads: { fail?: number; slow: boolean; throws?: boolean },
  store: Store,
  disk = { full: false, throws: false },
): Store {
  return {
    ...store,
    // A site's own store can throw before it returns a promise.
    compareAndSet: (expected, next) => {
      if (disk.throws) throw new Error("store unavailable");
      return store.compareAndSet(expected, next);
    },
    read: () => {
      if (reads.throws) throw new Error("store unavailable");
      return answer();
    },
  };
  async function answer() {
    if (reads.fail !== undefined && (reads.fail -= 1) < 0) {
      throw new Error("read failed");
    }
    const result = await store.read();
    if (reads.slow) await new Promise((resolve) => setTimeout(resolve, 50));
    return result;
  }
}

function tab(
  name: string,
  storage: Map<string, string>,
  clock: { now: number },
  consentDurationMs = 86_400_000,
) {
  const policyVersion = "policy-1";
  const reads: { fail?: number; slow: boolean; throws?: boolean } = {
    slow: false,
  };
  const disk = { full: false, throws: false };
  const calls: string[] = [];
  // The record each signal and receipt named, by its place in the history.
  const named: string[] = [];
  const told: ConsentDomainEvent[] = [];
  let writes = 0;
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
    broadcast: ({ events, record }) => {
      calls.push("broadcast");
      if (record) {
        named.push(`broadcast ${record.recordId} ${String(record.revision)}`);
      }
      told.push(...events);
      return Promise.resolve();
    },
    consentDurationMs,
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => clock.now,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion,
    }),
    receipt: ({ persistenceStatus, revision }) => {
      calls.push("receipt");
      named.push(`receipt ${String(revision)} ${persistenceStatus}`);
      return Promise.resolve();
    },
    reconcile: () => {
      calls.push("reconcile");
      return Promise.resolve();
    },
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: slowReads(
      reads,
      createLocalStorageDecisionStore({
        key: "opencookie.consent",
        schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
        storage: {
          getItem: (key) => storage.get(key) ?? null,
          removeItem: (key) => {
            writes += 1;
            storage.delete(key);
          },
          setItem: (key, value) => {
            if (disk.full) throw new Error("quota exceeded");
            writes += 1;
            storage.set(key, value);
          },
        },
      }),
      disk,
    ),
  });
  return { calls, client, disk, named, reads, told, writes: () => writes };
}

describe("adoption against a slow read and the clock", () => {
  it("never installs an old read over a withdrawal made in this tab meanwhile", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const other = tab("other", storage, clock);
    await other.client.initialize();
    await other.client.acceptAll();

    other.reads.slow = true;
    const adoption = other.client.adoptStoredDecision();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await other.client.withdrawConsent();
    const result = await adoption;

    expect(result).not.toBe("adopted");
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  it("adopts a decision that expired meanwhile as expired, with nothing permitted", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const deciding = tab("deciding", storage, clock, 1_000);
    const other = tab("other", storage, clock, 1_000);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.acceptAll();

    clock.now += 10_000;
    await other.client.adoptStoredDecision();

    const runtime = other.client.getSnapshot().runtime;
    expect(runtime.permittedPurposeIds).toEqual([]);
    expect(runtime.policyReconciliation?.status).not.toBe("current");
  });
});

// Browsers copy a write to the other tabs with a delay. A tab that loads in
// that moment still reads the old decision and stages and settles its grant
// over the refusal another tab has just saved.
describe("a refusal another tab's start overwrote with an older copy", () => {
  const KEY = "opencookie.consent";

  async function overwritten(
    refuse: (client: ReturnType<typeof tab>["client"]) => Promise<unknown>,
    staged: boolean,
  ) {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    await refusing.client.initialize();
    await refusing.client.acceptAll();
    const old = storage.get(KEY) ?? "";
    clock.now += 1_000;
    await refuse(refusing.client);
    const refused = storage.get(KEY);
    storage.set(
      KEY,
      staged
        ? JSON.stringify({
            ...(JSON.parse(old) as object),
            pendingGrant: { kind: "restore", transitionId: "transition-start" },
          })
        : old,
    );
    return { clock, refused, refusing, storage };
  }

  const REFUSALS = [
    ["reject all", (client) => client.rejectAll()],
    ["withdrawal", (client) => client.withdrawConsent()],
    ["empty save", (client) => client.savePreferences([])],
  ] as const satisfies readonly (readonly [
    string,
    (client: ReturnType<typeof tab>["client"]) => Promise<unknown>,
  ])[];

  it.each(
    REFUSALS.flatMap(([name, refuse]) =>
      [false, true].map((staged) => [name, staged, refuse] as const),
    ),
  )(
    "puts back a %s (grant still staged: %s)",
    async (_name, staged, refuse) => {
      const { clock, refused, refusing, storage } = await overwritten(
        refuse,
        staged,
      );

      await expect(refusing.client.adoptStoredDecision()).resolves.toBe(
        "unchanged",
      );

      expect(refusing.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
      expect(storage.get(KEY)).toBe(refused);
      const next = tab("next", storage, clock);
      await next.client.initialize();
      expect(next.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    },
  );

  it.each([
    ["rejects", { full: true }],
    ["throws at once", { throws: true }],
  ])("keeps the page refused when the write %s", async (_name, failure) => {
    const { refusing } = await overwritten(
      (client) => client.rejectAll(),
      false,
    );
    Object.assign(refusing.disk, failure);

    await expect(refusing.client.adoptStoredDecision()).resolves.toBe(
      "unchanged",
    );
    expect(refusing.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
  });

  it("still adopts a newer acceptance", async () => {
    const { clock, refusing, refused, storage } = await overwritten(
      (client) => client.rejectAll(),
      false,
    );
    storage.set(KEY, refused ?? "");
    const other = tab("other", storage, clock);
    await other.client.initialize();
    await other.client.acceptAll();

    await expect(refusing.client.adoptStoredDecision()).resolves.toBe(
      "adopted",
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(refusing.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  });
});

// The visitor chooses in one tab and refuses in another before that tab has
// heard of the choice. The refusal is the last thing the visitor did.
describe("a refusal in a tab that has not heard of another tab's choice", () => {
  it.each([
    ["reject all", (client) => client.rejectAll()],
    ["withdrawal", (client) => client.withdrawConsent()],
    ["empty save", (client) => client.savePreferences([])],
  ] as const satisfies readonly (readonly [
    string,
    (client: ReturnType<typeof tab>["client"]) => Promise<unknown>,
  ])[])("is never undone (%s)", async (_name, refuse) => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    const choosing = tab("choosing", storage, clock);
    await refusing.client.initialize();
    await refusing.client.acceptAll();
    await choosing.client.initialize();
    clock.now += 1_000;
    await choosing.client.rejectAll();
    clock.now += 1_000;
    await choosing.client.acceptAll();
    clock.now += 1_000;
    await refuse(refusing.client);

    await refusing.client.adoptStoredDecision();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(refusing.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    const next = tab("next", storage, clock);
    await next.client.initialize();
    expect(next.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  it("is saved as the next revision of the choice it answers", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    // Both tabs opened on the first visit, so each would name its own record.
    const refusing = tab("refusing", storage, clock);
    const choosing = tab("choosing", storage, clock);
    await refusing.client.initialize();
    await choosing.client.initialize();
    await choosing.client.acceptAll();
    const chosen = choosing.client.getSnapshot().record;
    clock.now += 1_000;

    const result = await refusing.client.rejectAll();

    expect(result.outcome).toBe("committed");
    expect(refusing.client.getSnapshot()).toMatchObject({
      lastPersistenceStatus: "confirmed",
      record: { recordId: chosen?.recordId, revision: 2 },
    });
    // What goes out names the record that is stored, and what changed in it.
    const recordId = String(chosen?.recordId);
    expect(refusing.named).toEqual([
      `broadcast ${recordId} 2`,
      "receipt 2 confirmed",
    ]);
    expect(refusing.told).toMatchObject([
      {
        changes: [{ from: "granted", purposeId: "analytics", to: "denied" }],
        recordId,
        revision: 2,
        type: "ConsentChanged",
      },
    ]);
    // The tab that chose takes the refusal over.
    expect(await choosing.client.adoptStoredDecision()).toBe("adopted");
    expect(choosing.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
  });

  it("replaces a choice that is still being saved", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    const choosing = tab("choosing", storage, clock);
    await refusing.client.initialize();
    await choosing.client.initialize();
    let refusal: Promise<unknown> | undefined;
    const unsubscribe = choosing.client.subscribe(() => {
      // The choice waits in the store for its broadcast.
      if (storage.size > 0 && !refusal) refusal = refusing.client.rejectAll();
    });

    await choosing.client.acceptAll();
    await refusal;
    unsubscribe();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await choosing.client.adoptStoredDecision();

    expect(refusal).toBeDefined();
    // The tab whose choice was replaced keeps everything blocked.
    expect(choosing.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    for (const { client } of [refusing, tab("next", storage, clock)]) {
      await client.initialize();
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect(client.getSnapshot().record?.method).toBe("reject-all");
    }
  });

  it("stays shown as not saved when the store holds something it cannot read", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    await refusing.client.initialize();
    await refusing.client.acceptAll();
    storage.set("opencookie.consent", "not a decision");

    await refusing.client.rejectAll();

    expect(refusing.client.getSnapshot()).toMatchObject({
      lastPersistenceStatus: "failed",
      runtime: { permittedPurposeIds: [] },
    });
  });

  // A tab that shows a refusal, or nothing yet, has nothing of its own to save.
  it.each([
    ["reject all", (client) => client.rejectAll()],
    ["withdrawal", (client) => client.withdrawConsent()],
    ["empty save", (client) => client.savePreferences([])],
  ] as const satisfies readonly (readonly [
    string,
    (client: ReturnType<typeof tab>["client"]) => Promise<unknown>,
  ])[])(
    "is saved though the tab already shows a refusal (%s)",
    async (_name, refuse) => {
      for (const shown of ["refusal", "nothing"] as const) {
        for (const choice of ["stored", "being saved"] as const) {
          const storage = new Map<string, string>();
          const clock = { now: 1_700_000_000_000 };
          const refusing = tab("refusing", storage, clock);
          await refusing.client.initialize();
          if (shown === "refusal") await refusing.client.rejectAll();
          const choosing = tab("choosing", storage, clock);
          await choosing.client.initialize();
          clock.now += 1_000;
          let refusal: Promise<unknown> | undefined;
          const before = storage.get("opencookie.consent");
          const unsubscribe = choosing.client.subscribe(() => {
            if (
              choice === "being saved" &&
              storage.get("opencookie.consent") !== before
            ) {
              refusal ??= refuse(refusing.client);
            }
          });
          await choosing.client.acceptAll();
          clock.now += 1_000;
          await (refusal ?? refuse(refusing.client));
          unsubscribe();
          await new Promise((resolve) => setTimeout(resolve, 20));

          await refusing.client.adoptStoredDecision();
          await choosing.client.adoptStoredDecision();
          const next = tab("next", storage, clock);
          await next.client.initialize();
          for (const { client } of [refusing, choosing, next]) {
            expect({
              choice,
              permitted: client.getSnapshot().runtime.permittedPurposeIds,
              shown,
            }).toEqual({ choice, permitted: [], shown });
          }
        }
      }
    },
  );

  it("writes nothing when the store holds a refusal too", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    const other = tab("other", storage, clock);
    await refusing.client.initialize();
    await refusing.client.rejectAll();
    await other.client.initialize();
    await other.client.acceptAll();
    await other.client.rejectAll();
    const stored = storage.get("opencookie.consent");
    const writes = refusing.writes();

    expect((await refusing.client.rejectAll()).outcome).toBe("unchanged");

    expect(refusing.writes()).toBe(writes);
    expect(storage.get("opencookie.consent")).toBe(stored);
  });

  it("leaves nothing that permits more when saving over that choice fails", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    const choosing = tab("choosing", storage, clock);
    await refusing.client.initialize();
    await choosing.client.initialize();
    await choosing.client.acceptAll();
    refusing.disk.full = true;

    await refusing.client.rejectAll();

    expect(refusing.client.getSnapshot().lastPersistenceStatus).toBe("failed");
    expect(storage.size).toBe(0);
  });

  it("needs only one read to find that choice from a tab that shows a refusal", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    const choosing = tab("choosing", storage, clock);
    await refusing.client.initialize();
    await refusing.client.rejectAll();
    await choosing.client.initialize();
    await choosing.client.acceptAll();
    refusing.reads.fail = 1;

    const result = await refusing.client.rejectAll();

    expect(result.outcome).toBe("committed");
    const next = tab("next", storage, clock);
    await next.client.initialize();
    expect(next.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  it("leaves a refusal unchanged when the store throws on that look", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    await refusing.client.initialize();
    await refusing.client.rejectAll();
    refusing.reads.throws = true;

    await expect(refusing.client.rejectAll()).resolves.toMatchObject({
      outcome: "unchanged",
    });
  });

  it.each([
    ["ConsentChanged", (client) => client.rejectAll()],
    ["ConsentWithdrawn", (client) => client.withdrawConsent()],
  ] as const satisfies readonly (readonly [
    string,
    (client: ReturnType<typeof tab>["client"]) => Promise<unknown>,
  ])[])(
    "tells what changed when that choice carries a later time (%s)",
    async (type, refuse) => {
      const storage = new Map<string, string>();
      const clock = { now: 1_700_000_000_000 };
      const later = { now: clock.now + 20_000 };
      const refusing = tab("refusing", storage, clock);
      await refusing.client.initialize();
      await refusing.client.acceptAll();
      const choosing = tab("choosing", storage, later);
      await choosing.client.initialize();
      await choosing.client.rejectAll();
      await choosing.client.acceptAll();
      refusing.told.length = 0;

      await refuse(refusing.client);

      expect(refusing.told).toMatchObject([
        {
          changes: [{ from: "granted", purposeId: "analytics", to: "denied" }],
          occurredAt: later.now,
          revision: 4,
          type,
        },
      ]);
      expect(refusing.named.at(-1)).toBe("receipt 4 confirmed");
    },
  );

  it("leaves the refusal it finds when saving over it fails", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    const other = tab("other", storage, clock);
    await refusing.client.initialize();
    await refusing.client.acceptAll();
    await other.client.initialize();
    await other.client.rejectAll();
    const stored = storage.get("opencookie.consent");
    refusing.disk.full = true;

    await refusing.client.withdrawConsent();

    expect(storage.get("opencookie.consent")).toBe(stored);
  });

  it("lets the visitor choose again after a refusal of a choice with a later time", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    const choosing = tab("choosing", storage, { now: clock.now + 20_000 });
    await refusing.client.initialize();
    await choosing.client.initialize();
    await choosing.client.acceptAll();
    await refusing.client.rejectAll();

    await expect(refusing.client.acceptAll()).resolves.toMatchObject({
      outcome: "committed",
    });
  });

  it("keeps a refusal's full duration when that choice's time is past its end", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const later = { now: clock.now + 2 * 86_400_000 };
    const refusing = tab("refusing", storage, clock);
    const choosing = tab("choosing", storage, later);
    await refusing.client.initialize();
    await choosing.client.initialize();
    await choosing.client.acceptAll();

    const result = await refusing.client.rejectAll();

    expect(result.outcome).toBe("committed");
    expect(JSON.parse(storage.get("opencookie.consent") ?? "")).toMatchObject({
      record: {
        decidedAt: later.now,
        expiresAt: later.now + 86_400_000,
        method: "reject-all",
      },
    });
  });

  it("dates a refusal no earlier than a choice another tab is still saving", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const later = { now: clock.now + 20_000 };
    const refusing = tab("refusing", storage, clock);
    const choosing = tab("choosing", storage, later);
    await refusing.client.initialize();
    await choosing.client.initialize();
    let refused: Promise<unknown> | undefined;
    choosing.client.subscribe(() => {
      if (!storage.get("opencookie.consent")?.includes("pendingGrant")) return;
      refused ??= refusing.client.rejectAll();
    });
    await choosing.client.acceptAll();
    await refused;

    expect(refused).toBeDefined();
    expect(refusing.told.at(-1)).toMatchObject({ occurredAt: later.now });
    expect(JSON.parse(storage.get("opencookie.consent") ?? "")).toMatchObject({
      record: { decidedAt: later.now, method: "reject-all" },
    });
  });

  it("shows the refusal a withdrawal finds in the store", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    const other = tab("other", storage, clock);
    await refusing.client.initialize();
    await other.client.initialize();
    await other.client.rejectAll();

    await refusing.client.withdrawConsent();

    expect(refusing.client.getSnapshot()).toMatchObject({
      preferencesOpen: false,
      record: { method: "reject-all" },
    });
  });

  it("withdraws the choice it finds, not the older one this tab knew", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    await refusing.client.initialize();
    await refusing.client.acceptAll();
    const choosing = tab("choosing", storage, clock);
    await choosing.client.initialize();
    await choosing.client.rejectAll();
    clock.now += 2000;
    await choosing.client.acceptAll();
    clock.now += 1000;

    await refusing.client.withdrawConsent();

    expect(JSON.parse(storage.get("opencookie.consent") ?? "")).toMatchObject({
      record: {
        decidedAt: clock.now - 1000,
        expiresAt: clock.now - 1000 + 86_400_000,
        method: "withdrawal",
        revision: 4,
        withdrawnAt: clock.now,
      },
    });
  });

  it("goes on from its own newer revision when the store holds an older copy", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const refusing = tab("refusing", storage, clock);
    await refusing.client.initialize();
    await refusing.client.acceptAll();
    const older = storage.get("opencookie.consent") ?? "";
    await refusing.client.rejectAll();
    await refusing.client.acceptAll();
    storage.set("opencookie.consent", older);

    await refusing.client.rejectAll();

    expect(refusing.named.at(-1)).toBe("receipt 4 confirmed");
    expect(JSON.parse(storage.get("opencookie.consent") ?? "")).toMatchObject({
      record: { method: "reject-all", revision: 4 },
    });
  });
});
