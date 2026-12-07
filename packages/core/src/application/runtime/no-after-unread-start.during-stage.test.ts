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

// After a start that could not read the store, a withdrawal or a save made
// while an Accept all made just before it still writes its stage settles. A
// withdrawal and a narrower save end as on a page that could read; a save that
// turns one purpose off and another on keeps off the purpose it turned off.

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

/** A tab on `storage`; its broadcasts stop answering after 50 calls. */
function tab(name: string, storage: Map<string, string>) {
  let unreadable = false;
  let broadcasts = 0;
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
    broadcasts: () => broadcasts,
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

const MICROTASKS = [1, 2, 3, 4, 5, 6, 7, 8];

/** An Accept all, then `no` a few microtasks later, over what `setUp` stored. */
async function acceptThenNo(
  setUp: (client: Client) => Promise<unknown>,
  no: (client: Client) => Promise<{ outcome: string }>,
  microtasks: number,
  readable: boolean,
) {
  const storage = new Map<string, string>();
  await stored(storage, setUp);
  const page = await start(storage, readable);
  const accepted = settled(page.client.acceptAll());
  for (let turn = 0; turn < microtasks; turn += 1) await Promise.resolve();
  const refused = settled(no(page.client));
  const outcomes = [await accepted, await refused];
  await flush();
  return {
    broadcasts: page.broadcasts(),
    next: await nextPageLoad(storage),
    outcomes,
    permitted: page.client.getSnapshot().runtime.permittedPurposeIds,
  };
}

const parity = {
  "a withdrawal": (client: Client) => client.withdrawConsent(),
  "a save with only Analytics on": (client: Client) =>
    client.savePreferences(["analytics"]),
} as const;

const parityCases = (Object.keys(parity) as (keyof typeof parity)[]).flatMap(
  (no) =>
    MICROTASKS.map((microtasks) => [no, microtasks] as [typeof no, number]),
);

describe("a no after an unread start made while an Accept all made just before it writes its stage", () => {
  it.each(parityCases)(
    "%s over a stored Accept all, %i microtasks after the Accept all, settles and ends as on a page that could read",
    async (no, microtasks) => {
      const acceptAll = (client: Client) => client.acceptAll();
      const read = await acceptThenNo(acceptAll, parity[no], microtasks, true);
      const unread = await acceptThenNo(
        acceptAll,
        parity[no],
        microtasks,
        false,
      );

      expect(unread.outcomes).not.toContain("still waiting");
      expect(unread.broadcasts).toBeLessThanOrEqual(50);
      expect(unread.next).toEqual(read.next);
      expect(unread.permitted).toEqual(read.permitted);
    },
  );

  it.each(MICROTASKS)(
    "a save with Marketing on and Analytics off over a stored save with only Analytics on, %i microtasks after the Accept all, settles and keeps Analytics off",
    async (microtasks) => {
      const unread = await acceptThenNo(
        (client) => client.savePreferences(["analytics"]),
        (client) => client.savePreferences(["marketing"]),
        microtasks,
        false,
      );

      expect(unread.outcomes).not.toContain("still waiting");
      expect(unread.broadcasts).toBeLessThanOrEqual(50);
      expect(unread.next.permitted).not.toContain("analytics");
      expect(unread.permitted).not.toContain("analytics");
    },
  );
});
