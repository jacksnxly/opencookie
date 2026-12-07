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

// After a start that could not read the store, a "no" keeps its effect. A
// withdrawal, or a save that keeps fewer purposes on than the decision the
// next page load would apply, reads the store first and is saved over what it
// finds: a stored grant, or one another tab left half-saved. It ends as on a
// page that could read, and the next page load never permits a purpose the
// visitor's latest choice turned off. When that read fails again, the "no"
// fails as on a page that could read whose write fails: nothing is saved, the
// tab permits nothing, and the same "no" once the store reads is saved.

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

/** A tab that stages an Accept all and is left before it is confirmed. */
async function halfSavedAcceptAll(storage: Map<string, string>) {
  const stager = tab("stager", storage, true);
  await stager.client.initialize();
  void stager.client.acceptAll();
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

const setups = {
  "a stored Accept all": (storage: Map<string, string>) =>
    stored(storage, (client) => client.acceptAll()),
  "an Accept all another tab left half-saved": halfSavedAcceptAll,
  "an Accept all another tab left half-saved over a stored Reject all": async (
    storage: Map<string, string>,
  ) => {
    await stored(storage, (client) => client.rejectAll());
    await halfSavedAcceptAll(storage);
  },
} as const;

type Setup = keyof typeof setups;

const noes = {
  "a withdrawal": {
    act: (client: Client) => client.withdrawConsent(),
    kept: [] as string[],
  },
  "a save with only Analytics on": {
    act: (client: Client) => client.savePreferences(["analytics"]),
    kept: ["analytics"],
  },
} as const;

type No = keyof typeof noes;

const cases: [No, Setup][] = [
  ["a withdrawal", "a stored Accept all"],
  ["a withdrawal", "an Accept all another tab left half-saved"],
  [
    "a withdrawal",
    "an Accept all another tab left half-saved over a stored Reject all",
  ],
  ["a save with only Analytics on", "a stored Accept all"],
  [
    "a save with only Analytics on",
    "an Accept all another tab left half-saved",
  ],
];

async function decide(no: No, setup: Setup, readable: boolean) {
  const storage = new Map<string, string>();
  await setups[setup](storage);
  const page = await start(storage, readable);
  const outcome = await settled(noes[no].act(page.client));
  await flush();
  return {
    next: await nextPageLoad(storage),
    outcome,
    permitted: page.client.getSnapshot().runtime.permittedPurposeIds,
  };
}

describe("a no after a start that could not read the store", () => {
  it.each(cases)(
    "%s over %s ends as on a page that could read, and the next page load permits only what it kept",
    async (no, setup) => {
      const read = await decide(no, setup, true);
      const unread = await decide(no, setup, false);

      expect(read.next.permitted).toEqual(noes[no].kept);
      expect(unread.outcome).toBe("committed");
      expect(unread).toEqual(read);
    },
  );

  it("a withdrawal over an empty store has nothing to withdraw and stores nothing", async () => {
    const storage = new Map<string, string>();
    const page = await start(storage, false);

    await expect(settled(page.client.withdrawConsent())).resolves.toBe(
      "not-applicable",
    );
    await flush();

    expect(storage.has(KEY)).toBe(false);
  });
});

const refusals = {
  "a Reject all": (client: Client) => client.rejectAll(),
  "a save with everything off": (client: Client) => client.savePreferences([]),
  ...Object.fromEntries(
    Object.entries(noes).map(([name, { act }]) => [name, act]),
  ),
} as Record<string, (client: Client) => Promise<{ outcome: string }>>;

/**
 * A "no" over a stored Accept all whose store fails to read, after a start
 * that read it or could not; then the same "no" once the store reads again.
 */
async function failThenRepeat(
  act: (client: Client) => Promise<{ outcome: string }>,
  readable: boolean,
) {
  const storage = new Map<string, string>();
  await stored(storage, (client) => client.acceptAll());
  const before = storage.get(KEY);
  const page = await start(storage, readable);
  page.setUnreadable(true);
  const outcome = await settled(act(page.client));
  await flush();
  const snapshot = page.client.getSnapshot();
  const failed = {
    outcome,
    permitted: snapshot.runtime.permittedPurposeIds,
    status: snapshot.lastPersistenceStatus,
    storeChanged: storage.get(KEY) !== before,
  };
  page.setUnreadable(false);
  const repeated = await settled(act(page.client));
  await flush();
  return { failed, next: await nextPageLoad(storage), repeated };
}

describe("a no after an unread start whose own read fails again", () => {
  it.each(Object.keys(refusals))(
    "%s fails as on a page that could read whose write fails, permits nothing and changes nothing; once the store reads it is saved",
    async (name) => {
      const act = refusals[name];
      if (act === undefined) throw new Error(`No action named ${name}.`);

      const read = await failThenRepeat(act, true);
      const unread = await failThenRepeat(act, false);

      expect(unread.failed.permitted).toEqual([]);
      expect(unread.failed.storeChanged).toBe(false);
      expect(unread.repeated).toBe("committed");
      expect(unread.next.permitted).not.toContain("marketing");
      expect(unread).toEqual(read);
    },
  );
});
