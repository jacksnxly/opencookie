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

// After a start that could not read the store, a save and a withdrawal read the
// store first and go by what the decision they find records, as a page that
// could read does: ids the policy does not name are rejected, and a grant a
// privacy signal restricts, or one made under an earlier policy version, is
// still a grant to withdraw or keep.

const KEY = "opencookie.consent";
const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

/** A privacy signal that restricts some purposes, and the policy version. */
interface Options {
  readonly restricted?: readonly string[];
  readonly version?: string;
}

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

/** A tab on `storage`. */
function tab(
  name: string,
  storage: Map<string, string>,
  { restricted = [], version = "policy-1" }: Options = {},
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
    broadcast: () => Promise.resolve(),
    consentDurationMs: DAY,
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => NOW,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: version,
    }),
    ...(restricted.length === 0
      ? {}
      : {
          privacyRestrictions: {
            purposeIds: restricted,
            resourceIds: [],
            serviceIds: [],
            source: "gpc" as const,
          },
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
  options: Options = {},
) {
  const earlier = tab("earlier", storage, options);
  await earlier.client.initialize();
  await choose(earlier.client);
  await flush();
  expect(storage.get(KEY)).not.toContain("pendingGrant");
}

/** A page whose start reads the store, or cannot; reads work afterwards. */
async function start(
  storage: Map<string, string>,
  readable: boolean,
  options: Options = {},
) {
  const page = tab("page", storage, options);
  page.setUnreadable(!readable);
  await page.client.initialize();
  page.setUnreadable(false);
  return page;
}

/** What the next page load reads and permits. */
async function nextPageLoad(
  storage: Map<string, string>,
  options: Options = {},
) {
  const next = tab("next", storage, options);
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
    result.then(
      (value) => value.outcome,
      (error: unknown) => `threw ${String(error)}`,
    ),
    delay(1_000).then(() => "still waiting"),
  ]);

/** Runs `act` on a page that could read and on one that could not; returns both ends. */
async function bothStarts(
  seed: (storage: Map<string, string>) => Promise<void>,
  act: (client: Client) => Promise<{ outcome: string }>,
  pageOptions: Options,
  nextOptions: Options,
) {
  const ends: unknown[] = [];
  for (const readable of [true, false]) {
    const storage = new Map<string, string>();
    await seed(storage);
    const before = storage.get(KEY);
    const page = await start(storage, readable, pageOptions);
    const outcome = await settled(act(page.client));
    await flush();
    ends.push({
      next: await nextPageLoad(storage, nextOptions),
      outcome,
      unchanged: storage.get(KEY) === before,
    });
  }
  return ends;
}

const acceptedAll = (storage: Map<string, string>) =>
  stored(storage, (client) => client.acceptAll());

describe("after a start that could not read the store, as on a page that could read", () => {
  for (const [name, ids] of [
    ["an id the policy does not name", ["analytcs"]],
    ["a known id and one the policy does not name", ["analytics", "analytcs"]],
    ["a value that is not a string", [42]],
  ] as const) {
    it(`a save with ${name}, over a stored Accept all, is rejected and stores nothing`, async () => {
      const ends = await bothStarts(
        acceptedAll,
        (client) => client.savePreferences(ids as unknown as string[]),
        {},
        {},
      );
      expect(ends[0]).toEqual({
        next: { method: "accept-all", permitted: ["analytics", "marketing"] },
        outcome: "rejected",
        unchanged: true,
      });
      expect(ends[1]).toEqual(ends[0]);
    });
  }

  it("a withdrawal over a stored grant a privacy signal restricts on this page is saved, and a later page without the signal permits nothing", async () => {
    const ends = await bothStarts(
      (storage) =>
        stored(storage, (client) => client.savePreferences(["marketing"])),
      (client) => client.withdrawConsent(),
      { restricted: ["marketing"] },
      {},
    );
    expect(ends[0]).toEqual({
      next: { method: "withdrawal", permitted: [] },
      outcome: "committed",
      unchanged: false,
    });
    expect(ends[1]).toEqual(ends[0]);
  });

  it("a save that keeps on a stored grant a privacy signal restricts on this page keeps it, and a later page without the signal permits it", async () => {
    const ends = await bothStarts(
      (storage) =>
        stored(storage, (client) => client.savePreferences(["marketing"])),
      (client) => client.savePreferences(["marketing"]),
      { restricted: ["marketing"] },
      {},
    );
    expect(ends[0]).toMatchObject({
      next: { method: "granular", permitted: ["marketing"] },
    });
    expect(ends[1]).toEqual(ends[0]);
  });

  it("a withdrawal over an Accept all made under an earlier policy version is saved, and a page on that version permits nothing", async () => {
    const ends = await bothStarts(
      (storage) =>
        stored(storage, (client) => client.acceptAll(), {
          version: "policy-1",
        }),
      (client) => client.withdrawConsent(),
      { version: "policy-2" },
      { version: "policy-1" },
    );
    expect(ends[0]).toMatchObject({
      next: { permitted: [] },
      outcome: "committed",
      unchanged: false,
    });
    expect(ends[1]).toEqual(ends[0]);
  });
});

describe("after a start that could not read the store, a save the domain rejects leaves the page as it found it", () => {
  for (const [name, seed, followUp] of [
    [
      "a withdrawal over a stored Reject all",
      (client: Client) => client.rejectAll(),
      (client: Client) => client.withdrawConsent(),
    ],
    [
      "Accept all over a stored Reject all",
      (client: Client) => client.rejectAll(),
      (client: Client) => client.acceptAll(),
    ],
    [
      "a read of a stored Accept all",
      (client: Client) => client.acceptAll(),
      (client: Client) => client.adoptStoredDecision(),
    ],
  ] as const) {
    it(`${name} afterwards ends as on a page where the save was never made`, async () => {
      const ends: unknown[] = [];
      for (const rejectedFirst of [false, true]) {
        const storage = new Map<string, string>();
        await stored(storage, seed);
        const before = storage.get(KEY);
        const page = await start(storage, false);
        if (rejectedFirst) {
          await expect(
            settled(page.client.savePreferences(["analytcs"])),
          ).resolves.toBe("rejected");
        }
        const outcome = await Promise.race([
          followUp(page.client).then((result) =>
            typeof result === "string" ? result : result.outcome,
          ),
          delay(1_000).then(() => "still waiting"),
        ]);
        await flush();
        const snapshot = page.client.getSnapshot();
        ends.push({
          next: await nextPageLoad(storage),
          outcome,
          permitted: snapshot.runtime.permittedPurposeIds,
          readiness: snapshot.readiness,
          record: snapshot.record?.method,
          unchanged: storage.get(KEY) === before,
        });
      }
      expect(ends[1]).toEqual(ends[0]);
    });
  }

  for (const [name, ids] of [
    ["an id the policy does not name", ["analytcs"]],
    ["a value that is not a string", [42]],
  ] as const) {
    it(`with ${name}: a later read restores the stored Accept all`, async () => {
      const storage = new Map<string, string>();
      await acceptedAll(storage);
      const page = await start(storage, false);
      await expect(
        settled(page.client.savePreferences(ids as unknown as string[])),
      ).resolves.toBe("rejected");

      await expect(page.client.adoptStoredDecision()).resolves.toBe("adopted");
      await flush();

      const snapshot = page.client.getSnapshot();
      expect(snapshot.readiness).toBe("ready");
      expect(snapshot.record?.method).toBe("accept-all");
      expect(snapshot.runtime.permittedPurposeIds).toEqual([
        "analytics",
        "marketing",
      ]);
    });

    it(`with ${name}: a later Accept all does not overwrite a stored Reject all`, async () => {
      const storage = new Map<string, string>();
      await stored(storage, (client) => client.rejectAll());
      const before = storage.get(KEY);
      const page = await start(storage, false);
      await expect(
        settled(page.client.savePreferences(ids as unknown as string[])),
      ).resolves.toBe("rejected");

      await expect(settled(page.client.acceptAll())).resolves.toBe("pending");
      await flush();

      expect(storage.get(KEY)).toBe(before);
      expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      await expect(nextPageLoad(storage)).resolves.toEqual({
        method: "reject-all",
        permitted: [],
      });
    });
  }
});
