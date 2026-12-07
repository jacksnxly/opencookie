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

// After a start that could not read the store, a save reads the store first and
// keeps on only what the decision a page load would apply grants. That
// decision is another tab's half-saved save when one is staged, and a decision
// past its expiry is none: a page load clears it and asks again.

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

/** A tab on `storage`; its broadcasts never settle when `stalls` is set. */
function tab(
  name: string,
  storage: Map<string, string>,
  stalls = false,
  at = NOW,
) {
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
    consentDurationMs: DAY,
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => at,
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

/** A page that stores a choice and confirms it, at `at`. */
async function stored(
  storage: Map<string, string>,
  choose: (client: Client) => Promise<unknown>,
  at = NOW,
) {
  const earlier = tab("earlier", storage, false, at);
  await earlier.client.initialize();
  await choose(earlier.client);
  await flush();
  expect(storage.get(KEY)).not.toContain("pendingGrant");
}

/** Another tab stages a save with only Analytics on and is left before it is confirmed. */
async function halfSavedAnalyticsOnly(storage: Map<string, string>) {
  const stager = tab("stager", storage, true);
  await stager.client.initialize();
  void stager.client.savePreferences(["analytics"]);
  await flush();
  expect(storage.get(KEY)).toContain("pendingGrant");
}

/** A page whose start reads the store, or cannot; reads work afterwards. */
async function start(storage: Map<string, string>, readable: boolean) {
  const page = tab("page", storage);
  page.setUnreadable(!readable);
  await page.client.initialize();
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
    readiness: snapshot.readiness,
  };
}

/** The outcome, or "still waiting" when it has not settled within a second. */
const settled = (result: Promise<{ outcome: string }>) =>
  Promise.race([
    result.then((value) => value.outcome),
    delay(1_000).then(() => "still waiting"),
  ]);

describe("a save after a start that could not read the store", () => {
  it("with only Marketing on, over another tab's half-saved save of only Analytics staged on a stored Reject all, saves Analytics off and the staged save never completes", async () => {
    const storage = new Map<string, string>();
    await stored(storage, (client) => client.rejectAll());
    await halfSavedAnalyticsOnly(storage);
    const page = await start(storage, false);
    expect(page.client.getSnapshot().readiness).toBe("invalid");

    await expect(
      settled(page.client.savePreferences(["marketing"])),
    ).resolves.toBe("committed");
    await flush();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get(KEY)).not.toContain("pendingGrant");
    await expect(nextPageLoad(storage)).resolves.toMatchObject({
      permitted: [],
      readiness: "ready",
    });
  });

  for (const [name, choose] of [
    ["an Accept all", (client: Client) => client.acceptAll()],
    ["a Reject all", (client: Client) => client.rejectAll()],
  ] as const) {
    it(`with Analytics on, over ${name} stored past its expiry, is saved as chosen, as on a page that could read`, async () => {
      const outcomes: unknown[] = [];
      for (const readable of [true, false]) {
        const storage = new Map<string, string>();
        await stored(storage, choose, NOW - 2 * DAY);
        const page = await start(storage, readable);

        const outcome = await settled(
          page.client.savePreferences(["analytics"]),
        );
        await flush();

        outcomes.push({
          next: await nextPageLoad(storage),
          outcome,
          permitted: page.client.getSnapshot().runtime.permittedPurposeIds,
        });
      }
      expect(outcomes[0]).toEqual({
        next: {
          method: "granular",
          permitted: ["analytics"],
          readiness: "ready",
        },
        outcome: "committed",
        permitted: ["analytics"],
      });
      expect(outcomes[1]).toEqual(outcomes[0]);
    });
  }
});
