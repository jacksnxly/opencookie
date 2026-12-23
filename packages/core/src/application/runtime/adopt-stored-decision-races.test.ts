import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type DecisionStore,
} from "../../index.js";

// Adoption reads the store, and the read can be slow. A decision this tab makes
// while the read is out wins: the old read is never installed over it. And a
// stored decision is judged at the current time, so one that expired while the
// tab was in the background is adopted as expired, never as current.

// A store whose read takes what is stored when it is called and answers later,
// as a slow or remote store would.
function slowReads<Store extends DecisionStore>(
  reads: { slow: boolean },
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
    read: async () => {
      const result = await store.read();
      if (reads.slow) await new Promise((resolve) => setTimeout(resolve, 50));
      return result;
    },
  };
}

function tab(
  name: string,
  storage: Map<string, string>,
  clock: { now: number },
  consentDurationMs = 86_400_000,
) {
  const policyVersion = "policy-1";
  const reads = { slow: false };
  const disk = { full: false, throws: false };
  const calls: string[] = [];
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
    broadcast: () => {
      calls.push("broadcast");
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
    receipt: () => {
      calls.push("receipt");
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
  return { calls, client, disk, reads, writes: () => writes };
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
});
