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

// After a start that could not read the store, a save with a purpose on reads
// the store first. When that read finds a value no page can use, one that is
// not JSON or a decision of a newer schema, nothing it grants is written over
// it: the store keeps the value, and neither this page nor the next permits
// anything. A refusal stored by a newer version is never turned into a "yes".
// A withdrawal, a Reject all and a save with everything off try to store a
// refusal in its place, since they cannot tell what is stored: the built-in
// store keeps the value, they end degraded, and nothing is permitted.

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

/** A page whose start could not read the store; reads work afterwards. */
async function unreadStart(storage: Map<string, string>) {
  const page = tab("page", storage);
  page.setUnreadable(true);
  await page.client.initialize();
  expect(page.client.getSnapshot().readiness).toBe("invalid");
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
    permitted: snapshot.runtime.permittedPurposeIds,
    readiness: snapshot.readiness,
  };
}

/** Settles within a second, or reports that it is still waiting. */
const settled = (result: Promise<{ outcome: string }>) =>
  Promise.race([
    result.then((value) => value.outcome),
    delay(1_000).then(() => "still waiting"),
  ]);

/** Stored values no page can use. */
const UNUSABLE: readonly [
  string,
  (storage: Map<string, string>) => Promise<void>,
][] = [
  [
    "that is not JSON",
    (storage) => {
      storage.set(KEY, "{not json");
      return Promise.resolve();
    },
  ],
  [
    "that a newer schema stored as a Reject all",
    async (storage) => {
      await stored(storage, (client) => client.rejectAll());
      const value = storage.get(KEY) ?? "";
      expect(value).toMatch(/"schemaVersion":\s*\d+/);
      storage.set(
        KEY,
        value.replace(/"schemaVersion":\s*\d+/, '"schemaVersion":999'),
      );
    },
  ],
];

describe("a save with Marketing on after a start that could not read the store, over a stored value no page can use", () => {
  for (const [name, seed] of UNUSABLE) {
    it(`${name}, writes nothing over it and permits nothing`, async () => {
      const storage = new Map<string, string>();
      await seed(storage);
      const before = storage.get(KEY);
      const page = await unreadStart(storage);

      await settled(page.client.savePreferences(["marketing"]));
      await flush();

      expect(storage.get(KEY)).toBe(before);
      expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      await expect(nextPageLoad(storage)).resolves.toEqual({
        permitted: [],
        readiness: "invalid",
      });
    });
  }
});

describe("a refusal after a start that could not read the store, over a stored value no page can use", () => {
  const refusals: readonly [
    string,
    (client: Client) => Promise<{ outcome: string }>,
  ][] = [
    ["a withdrawal", (client) => client.withdrawConsent()],
    ["a Reject all", (client) => client.rejectAll()],
    ["a save with everything off", (client) => client.savePreferences([])],
  ];

  for (const [name, seed] of UNUSABLE) {
    for (const [action, act] of refusals) {
      it(`${action}, over a value ${name}, tries to store a refusal: the store keeps the value, it ends degraded and nothing is permitted`, async () => {
        const storage = new Map<string, string>();
        await seed(storage);
        const before = storage.get(KEY);
        const page = await unreadStart(storage);

        await expect(settled(act(page.client))).resolves.toBe("degraded");
        await flush();

        expect(storage.get(KEY)).toBe(before);
        expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
          [],
        );
        await expect(nextPageLoad(storage)).resolves.toEqual({
          permitted: [],
          readiness: "invalid",
        });
      });
    }
  }
});
