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

// After a start that could not read the store, a save reads the store first. A
// refusal made while that read is pending wins, as on a page that could read:
// the save is dropped and never stored after it, even when the store already
// holds a refusal and the newer one therefore changes nothing. Over a stored
// Accept all the refusal also wins when it comes in the same turn.

const KEY = "opencookie.consent";
const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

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

/** A tab on `storage` whose store reads can be held back. */
function tab(name: string, storage: Map<string, string>) {
  let unreadable = false;
  let gate: Promise<void> | undefined;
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
    broadcast: () => Promise.resolve(),
    consentDurationMs: DAY,
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => NOW,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: "policy-1",
    }),
    reconcile: () => Promise.resolve(),
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: {
      ...store,
      read: () => (gate ? gate.then(() => store.read()) : store.read()),
    },
  });
  return {
    client,
    /** Holds back every store read until the returned function is called. */
    hold: () => {
      let open = () => {};
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      return () => {
        gate = undefined;
        open();
      };
    },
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
  expect(storage.get(KEY)).toBeDefined();
}

/** A page whose start could not read the store; reads work afterwards. */
async function unreadStart(storage: Map<string, string>) {
  const page = tab("page", storage);
  page.setUnreadable(true);
  await page.client.initialize();
  page.setUnreadable(false);
  expect(page.client.getSnapshot().readiness).toBe("invalid");
  return page;
}

/** What the next page load permits. */
async function nextPageLoad(storage: Map<string, string>) {
  const next = tab("next", storage);
  await next.client.initialize();
  await flush();
  return next.client.getSnapshot().runtime.permittedPurposeIds;
}

/** The outcome, or "still waiting" when it has not settled within a second. */
const settled = (result: Promise<{ outcome: string }>) =>
  Promise.race([
    result.then(
      (value) => value.outcome,
      (error: unknown) => `threw ${String(error)}`,
    ),
    delay(1_000).then(() => "still waiting"),
  ]);

describe("after a start that could not read the store, a refusal made while an earlier save reads the store", () => {
  const refusals = [
    ["Reject all", (client: Client) => client.rejectAll()],
    [
      "a save with everything off",
      (client: Client) => client.savePreferences([]),
    ],
  ] as const;
  const pending = ["while the save's read is pending", true] as const;
  const sameTurn = ["in the same turn", false] as const;
  const seeds = [
    ["a stored Reject all", (client: Client) => client.rejectAll(), [pending]],
    [
      "a stored Accept all",
      (client: Client) => client.acceptAll(),
      [sameTurn, pending],
    ],
  ] as const;

  for (const [seedName, seed, timings] of seeds) {
    for (const [refusalName, refuse] of refusals) {
      for (const [timing, held] of timings) {
        it(`${refusalName} ${timing}, over ${seedName}, wins: the save is dropped and the next page load permits nothing`, async () => {
          const storage = new Map<string, string>();
          await stored(storage, seed);
          const page = await unreadStart(storage);

          const release = held ? page.hold() : undefined;
          const save = page.client.savePreferences(["analytics", "marketing"]);
          if (release) await delay(5);
          const refusal = refuse(page.client);
          release?.();

          await expect(settled(save)).resolves.toBe("invalidated");
          await expect(settled(refusal)).resolves.not.toBe("still waiting");
          await flush();
          expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
            [],
          );
          await expect(nextPageLoad(storage)).resolves.toEqual([]);
        });
      }
    }
  }
});
