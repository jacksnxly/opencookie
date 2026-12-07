import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";

// A refusal made after a start that could not read the store, while an Accept
// all made just before it still writes its stage, settles and ends as on a
// page that could read: the next page load and the page permit the same.

const KEY = "opencookie.consent";

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const flush = async () => {
  for (let turn = 0; turn < 4; turn += 1) await delay(0);
};

function tab(name: string, storage: Map<string, string>) {
  let broadcasts = 0;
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
  const store = createLocalStorageDecisionStore({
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
  let sequence = 0;
  const client = createOpenCookie({
    // A pass that repeats without end stalls here instead of starving the
    // timers that report it.
    broadcast: () =>
      (broadcasts += 1) > 50
        ? new Promise<void>(() => undefined)
        : Promise.resolve(),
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
    broadcasts: () => broadcasts,
    client,
    setUnreadable: (value: boolean) => {
      unreadable = value;
    },
  };
}

type Client = ReturnType<typeof tab>["client"];

/** A page that stores a choice and confirms it. */
async function storeChoice(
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
  };
}

/** The outcome, or "still waiting" when it has not settled within a second. */
const settled = (result: Promise<{ outcome: string }>) =>
  Promise.race([
    result.then((value) => value.outcome),
    delay(1_000).then(() => "still waiting"),
  ]);

const storedChoices = {
  "a stored Accept all": (client: Client) => client.acceptAll(),
  "a stored Reject all": (client: Client) => client.rejectAll(),
  "a stored save with every purpose off": (client: Client) =>
    client.savePreferences([]),
} as const;

type StoredChoice = keyof typeof storedChoices;

const cases = (Object.keys(storedChoices) as StoredChoice[]).flatMap((choice) =>
  [1, 2, 3, 4, 5, 6, 7, 8].map(
    (microtasks) => [choice, microtasks] as [StoredChoice, number],
  ),
);

/** An Accept all, then a Reject all a few microtasks later. */
async function acceptThenRefuse(
  choice: StoredChoice,
  microtasks: number,
  readable: boolean,
) {
  const storage = new Map<string, string>();
  await storeChoice(storage, storedChoices[choice]);
  const page = await start(storage, readable);
  const accepted = settled(page.client.acceptAll());
  for (let turn = 0; turn < microtasks; turn += 1) await Promise.resolve();
  const refused = settled(page.client.rejectAll());
  const outcomes = [await accepted, await refused];
  await flush();
  return {
    broadcasts: page.broadcasts(),
    next: await nextPageLoad(storage),
    outcomes,
    permitted: page.client.getSnapshot().runtime.permittedPurposeIds,
  };
}

describe("a refusal after an unread start made while an Accept all made just before it writes its stage", () => {
  it.each(cases)(
    "over %s, %i microtasks after the Accept all, settles and ends as on a page that could read",
    async (choice, microtasks) => {
      const read = await acceptThenRefuse(choice, microtasks, true);
      const unread = await acceptThenRefuse(choice, microtasks, false);

      expect(unread.outcomes).not.toContain("still waiting");
      expect(unread.broadcasts).toBeLessThanOrEqual(50);
      expect(unread.next).toEqual(read.next);
      expect(unread.permitted).toEqual(read.permitted);
    },
  );
});
