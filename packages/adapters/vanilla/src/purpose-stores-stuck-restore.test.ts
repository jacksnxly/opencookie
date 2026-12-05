import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type DecisionStore,
  type OpenCookie,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  mountOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// A decision the page restores when it loads can get stuck: the browser
// refuses its write, so the tab permits nothing while the stored decision
// still grants the purpose, and the purpose's declared storage stays. A choice
// made next in that tab that leaves the purpose out deletes its storage at
// once, even when that choice fails to save too, as a narrowing does on any
// page. A choice that still grants the purpose keeps its storage: after its
// failed write the client may have removed the stored decision, or not, and
// the next load applies whatever is stored. Each case reads the analytics
// vendor's key, `an_id`, at the moments it names.

const NOW = 1_700_000_000_000;
const DECISION_KEY = "opencookie.consent";
const STORES = { advertising: ["local:ad_*"], analytics: ["local:an_*"] };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const settleAll = async () => {
  for (let turn = 0; turn < 5; turn += 1) await settle();
};

const TWO_PURPOSES: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: ["advertising", "analytics"].map((id) => ({
    dataCategoryIds: ["usage-event"],
    disclosure: `Uses ${id}.`,
    id,
    operationIds: ["measure"],
    providerIds: ["site-operator"],
    recipientIds: ["site-operator"],
    retentionIds: ["thirteen-months"],
  })) as unknown as PolicyDefinition["purposes"],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

type WebStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * A tab that records each `opencookie:change` with what `an_id` held while
 * its listeners ran.
 */
function page() {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const document = window.document as unknown as Document;
  const localStorage = (window as unknown as { localStorage: Storage })
    .localStorage;
  const vendorKey = () => localStorage.getItem("an_id");
  const seen: {
    readonly an_id: string | null;
    readonly detail: OpenCookieChangeDetail;
  }[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    seen.push({
      an_id: vendorKey(),
      detail: (event as CustomEvent<OpenCookieChangeDetail>).detail,
    });
  });
  return { document, localStorage, seen, vendorKey, window };
}

/** The next page load: a new tab holding everything the last one stored. */
function nextLoad(previous: Storage) {
  const next = page();
  for (let index = 0; index < previous.length; index += 1) {
    const key = previous.key(index);
    if (key !== null) {
      next.localStorage.setItem(key, previous.getItem(key) ?? "");
    }
  }
  return next;
}

/** The tab's storage, refusing every write while the browser has no room. */
function storageOf(tab: ReturnType<typeof page>, full: () => boolean) {
  return {
    getItem: (key: string) => tab.localStorage.getItem(key),
    removeItem: (key: string) => {
      tab.localStorage.removeItem(key);
    },
    setItem: (key: string, value: string) => {
      if (full()) {
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      }
      tab.localStorage.setItem(key, value);
    },
  } satisfies WebStorage;
}

/** The decision an earlier visit stored through the bootstrap, as stored. */
async function storedDecision(granted: readonly string[]): Promise<string> {
  const earlier = page();
  const started = bootstrapOpenCookie({
    document: earlier.document,
    policyDefinition: TWO_PURPOSES,
  });
  await started.ready;
  const result = await started.client.savePreferences(granted);
  await settleAll();
  const raw = earlier.localStorage.getItem(DECISION_KEY);
  started.destroy();
  earlier.window.close();
  if (result.outcome !== "committed" || raw === null) {
    throw new Error("The earlier visit must store its decision.");
  }
  return raw;
}

/** A tab that loads with the stored decision and the vendor's key. */
function returningTab(raw: string) {
  const tab = page();
  tab.localStorage.setItem(DECISION_KEY, raw);
  tab.localStorage.setItem("an_id", "visitor-1");
  return tab;
}

/** A client the site creates itself, so the mount hears no correction. */
function ownClient(storage: WebStorage): OpenCookie {
  const policy = definePolicy(TWO_PURPOSES);
  if (!policy.ok) throw new Error("The test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: [],
    services: [],
  });
  if (!resourcePolicy.ok) throw new Error("The resources must be valid.");
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: "policy-1",
    }),
    reconcile: () => Promise.resolve(),
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: createLocalStorageDecisionStore({
      key: DECISION_KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage,
    }),
  });
}

/** The decision an earlier visit stored through a site's own client. */
async function storedOwnDecision(granted: readonly string[]): Promise<string> {
  const earlier = page();
  const client = ownClient(earlier.localStorage);
  await client.initialize();
  const result = await client.savePreferences(granted);
  await settleAll();
  const raw = earlier.localStorage.getItem(DECISION_KEY);
  earlier.window.close();
  if (result.outcome !== "committed" || raw === null) {
    throw new Error("The earlier visit must store its decision.");
  }
  return raw;
}

/** A site's store that refuses every write and removal while it is down. */
function outageStore(
  tab: ReturnType<typeof page>,
  down: () => boolean,
): DecisionStore {
  const local = createLocalStorageDecisionStore({
    key: DECISION_KEY,
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: tab.localStorage,
  });
  const refuse = () =>
    Promise.reject(new Error("The consent service is unavailable."));
  return {
    ...local,
    clearIfCurrent: (expected) =>
      down() ? refuse() : local.clearIfCurrent(expected),
    compareAndSet: (expected, candidate) =>
      down() ? refuse() : local.compareAndSet(expected, candidate),
  };
}

/** A returning visit that loads in a browser with no room to write. */
async function stuckVisit(granted: readonly string[]) {
  const raw = await storedDecision(granted);
  const tab = returningTab(raw);
  const started = bootstrapOpenCookie({
    document: tab.document,
    policyDefinition: TWO_PURPOSES,
    purposeStores: STORES,
    storage: storageOf(tab, () => true),
  });
  await started.ready;
  // The premise: the restore is stuck where its write was refused, so this
  // tab permits nothing while the stored decision grants the purposes.
  const { pendingGrant, runtime } = started.client.getSnapshot();
  expect(pendingGrant?.phase).toBe("persistence");
  expect([...(pendingGrant?.grantedPurposeIds ?? [])].sort()).toEqual(
    [...granted].sort(),
  );
  expect(runtime.permittedPurposeIds).toEqual([]);
  expect(tab.localStorage.getItem(DECISION_KEY)).toBe(raw);
  expect(tab.vendorKey()).toBe("visitor-1");
  return { raw, started, tab };
}

/** The next page load: what it permits and whether the vendor's key is left. */
async function loadAgain(tab: ReturnType<typeof page>) {
  const next = nextLoad(tab.localStorage);
  const again = bootstrapOpenCookie({
    document: next.document,
    policyDefinition: TWO_PURPOSES,
    purposeStores: STORES,
  });
  await again.ready;
  await settleAll();
  const { record, runtime } = again.client.getSnapshot();
  const seen = {
    permitted: runtime.permittedPurposeIds,
    stored: record !== undefined,
    vendorKey: next.vendorKey(),
  };
  again.destroy();
  next.window.close();
  return seen;
}

const RESTORED_ONLY = [
  {
    an_id: "visitor-1",
    detail: { permitted: [], restored: true, revoked: [] },
  },
];

const DROPPING_CHOICES = [
  ["Reject all", (client: OpenCookie) => client.rejectAll()],
  ["a withdrawal", (client: OpenCookie) => client.withdrawConsent()],
  [
    "a choice that leaves it out",
    (client: OpenCookie) => client.savePreferences([]),
  ],
] as const;

const GRANTING_CHOICES = [
  ["Try saving again", (client: OpenCookie) => client.retryPendingGrant()],
  [
    "the same choice saved again",
    (client: OpenCookie) => client.savePreferences(["analytics"]),
  ],
  ["Accept all", (client: OpenCookie) => client.acceptAll()],
] as const;

describe("a purpose's declared storage after a restore stuck at load", () => {
  it.each(DROPPING_CHOICES)(
    "is gone at once when %s fails to save, and the next load finds nothing stored",
    async (_choice, choose) => {
      const { started, tab } = await stuckVisit(["analytics"]);

      await choose(started.client);
      await settleAll();

      // The choice leaves analytics out, so its storage goes at once. What
      // the tab permits has not changed, so nothing is announced.
      expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
      expect(tab.localStorage.getItem(DECISION_KEY)).toBeNull();
      expect(tab.vendorKey()).toBeNull();
      expect(tab.seen).toEqual(RESTORED_ONLY);
      started.destroy();

      expect(await loadAgain(tab)).toEqual({
        permitted: [],
        stored: false,
        vendorKey: null,
      });
      tab.window.close();
    },
  );

  it.each(GRANTING_CHOICES)(
    "stays when %s fails to save, until the next load finds nothing stored",
    async (_choice, choose) => {
      const { started, tab } = await stuckVisit(["analytics"]);

      await choose(started.client);
      await settleAll();

      // The choice still grants analytics. The client removed the stored
      // decision after the failed write here, but the mount cannot tell that
      // from a removal that failed, so the storage stays for this page.
      expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
      expect(tab.localStorage.getItem(DECISION_KEY)).toBeNull();
      expect(tab.vendorKey()).toBe("visitor-1");
      expect(tab.seen).toEqual(RESTORED_ONLY);
      started.destroy();

      expect(await loadAgain(tab)).toEqual({
        permitted: [],
        stored: false,
        vendorKey: null,
      });
      tab.window.close();
    },
  );

  it("keeps what a failed choice still grants and deletes what it leaves out", async () => {
    const raw = await storedDecision(["advertising", "analytics"]);
    const tab = returningTab(raw);
    tab.localStorage.setItem("ad_id", "visitor-2");
    const started = bootstrapOpenCookie({
      document: tab.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      storage: storageOf(tab, () => true),
    });
    await started.ready;
    expect(started.client.getSnapshot().pendingGrant?.phase).toBe(
      "persistence",
    );

    await started.client.savePreferences(["analytics"]);
    await settleAll();

    expect(tab.localStorage.getItem("ad_id")).toBeNull();
    expect(tab.vendorKey()).toBe("visitor-1");
    started.destroy();
    tab.window.close();
  });

  it.each(GRANTING_CHOICES)(
    "survives %s once the browser has room again, as the choice grants it",
    async (_choice, choose) => {
      const raw = await storedDecision(["analytics"]);
      const tab = returningTab(raw);
      let full = true;
      const started = bootstrapOpenCookie({
        document: tab.document,
        policyDefinition: TWO_PURPOSES,
        purposeStores: STORES,
        storage: storageOf(tab, () => full),
      });
      await started.ready;
      expect(started.client.getSnapshot().pendingGrant).toMatchObject({
        phase: "persistence",
      });

      full = false;
      const result = await choose(started.client);
      await settleAll();

      expect(result.outcome).toBe("committed");
      expect(
        started.client.getSnapshot().runtime.permittedPurposeIds,
      ).toContain("analytics");
      expect(tab.vendorKey()).toBe("visitor-1");
      expect(tab.seen.map(({ an_id }) => an_id)).toEqual([
        "visitor-1",
        "visitor-1",
      ]);
      started.destroy();
      tab.window.close();
    },
  );

  it.each(GRANTING_CHOICES)(
    "stays when %s fails while the site's store keeps the stored decision, and the next load applies it",
    async (_choice, choose) => {
      const raw = await storedDecision(["analytics"]);
      const tab = returningTab(raw);
      const started = bootstrapOpenCookie({
        document: tab.document,
        policyDefinition: TWO_PURPOSES,
        purposeStores: STORES,
        store: outageStore(tab, () => true),
      });
      await started.ready;
      expect(started.client.getSnapshot().pendingGrant).toMatchObject({
        grantedPurposeIds: ["analytics"],
        phase: "persistence",
      });

      await choose(started.client);
      await settleAll();

      // Neither the write nor the removal went through, so the stored
      // decision still grants analytics.
      expect(tab.localStorage.getItem(DECISION_KEY)).toBe(raw);
      expect(tab.vendorKey()).toBe("visitor-1");
      started.destroy();

      expect(await loadAgain(tab)).toEqual({
        permitted: ["analytics"],
        stored: true,
        vendorKey: "visitor-1",
      });
      tab.window.close();
    },
  );

  it("is gone at once when Reject all fails while the site's store keeps the stored decision", async () => {
    const raw = await storedDecision(["analytics"]);
    const tab = returningTab(raw);
    const started = bootstrapOpenCookie({
      document: tab.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      store: outageStore(tab, () => true),
    });
    await started.ready;
    expect(started.client.getSnapshot().pendingGrant?.phase).toBe(
      "persistence",
    );

    await started.client.rejectAll();
    await settleAll();

    // The visitor's choice leaves analytics out, as a narrowing does on any
    // page, although the store could not remove the stored decision.
    expect(tab.localStorage.getItem(DECISION_KEY)).toBe(raw);
    expect(tab.vendorKey()).toBeNull();
    started.destroy();
    tab.window.close();
  });

  it.each(GRANTING_CHOICES)(
    "stays when %s follows another tab's Accept all in a tab whose restore was stuck",
    async (_choice, choose) => {
      const raw = await storedDecision(["analytics"]);
      // Two tabs share the stored decision, held in the first tab's storage,
      // and do not hear each other. The second tab's restore is stuck.
      const first = page();
      first.localStorage.setItem(DECISION_KEY, raw);
      const second = page();
      second.localStorage.setItem("an_id", "visitor-1");
      let full = true;
      const stuck = bootstrapOpenCookie({
        document: second.document,
        policyDefinition: TWO_PURPOSES,
        purposeStores: STORES,
        storage: storageOf(first, () => full),
      });
      await stuck.ready;
      expect(stuck.client.getSnapshot().pendingGrant?.phase).toBe(
        "persistence",
      );

      const other = bootstrapOpenCookie({
        document: first.document,
        policyDefinition: TWO_PURPOSES,
      });
      await other.ready;
      await settleAll();
      expect((await other.client.acceptAll()).outcome).toBe("committed");
      await settleAll();

      full = false;
      await choose(stuck.client);
      await settleAll();

      // The stored decision grants analytics throughout.
      expect(second.vendorKey()).toBe("visitor-1");
      stuck.destroy();
      other.destroy();
      first.window.close();
      second.window.close();
    },
  );

  it("survives a restore whose write the browser refuses late, at load", async () => {
    const raw = await storedDecision(["analytics"]);
    const tab = returningTab(raw);
    const localStore = createLocalStorageDecisionStore({
      key: DECISION_KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: tab.localStorage,
    });
    const store: DecisionStore = {
      ...localStore,
      compareAndSet: () =>
        new Promise((_resolve, reject) =>
          setTimeout(() => {
            reject(
              new DOMException(
                "The quota has been exceeded.",
                "QuotaExceededError",
              ),
            );
          }, 20),
        ),
    };
    const started = bootstrapOpenCookie({
      document: tab.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      store,
    });
    await started.ready;
    await new Promise((resolve) => setTimeout(resolve, 60));
    await settleAll();

    expect(started.client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["analytics"],
      phase: "persistence",
    });
    expect(tab.localStorage.getItem(DECISION_KEY)).toBe(raw);
    expect(tab.vendorKey()).toBe("visitor-1");
    started.destroy();
    tab.window.close();
  });

  it.each([
    ["Reject all", (client: OpenCookie) => client.rejectAll(), null],
    ["Accept all", (client: OpenCookie) => client.acceptAll(), "visitor-1"],
  ] as const)(
    "follows what %s grants when it fails to save on a site's own client",
    async (_choice, choose, vendorKey) => {
      const raw = await storedOwnDecision(["analytics"]);
      const tab = returningTab(raw);
      const client = ownClient(storageOf(tab, () => true));
      const mounted = mountOpenCookie({
        client,
        document: tab.document,
        purposeStores: STORES,
      });
      await mounted.ready;
      expect(client.getSnapshot().pendingGrant).toMatchObject({
        grantedPurposeIds: ["analytics"],
        phase: "persistence",
      });
      expect(tab.vendorKey()).toBe("visitor-1");

      await choose(client);
      await settleAll();

      expect(tab.localStorage.getItem(DECISION_KEY)).toBeNull();
      expect(tab.vendorKey()).toBe(vendorKey);
      mounted.destroy();
      tab.window.close();
    },
  );
});
