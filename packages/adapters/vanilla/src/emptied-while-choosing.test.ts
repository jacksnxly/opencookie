import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type OpenCookie,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startAutoBootstrapInTurns } from "./auto-bootstrap.js";
import {
  bootstrapOpenCookie,
  createOpenCookieBrowserBinding,
  type BootstrapOpenCookieOptions,
} from "./index.js";

// The site, another page or the visitor can remove the stored decision at the
// very moment a tab announces its own choice, just before the tab reads the
// store back. The empty store must not become what the tab takes as known: it
// reloads, like any tab whose decision is removed, instead of keeping optional
// purposes with nothing stored.

const DECISION_KEY = "opencookie.consent";
const PURPOSES = ["advertising", "analytics", "personalization"];

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: PURPOSES.map((id) => ({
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

/** The one script the page declares, with the storage its vendor writes. */
const ANALYTICS =
  '<script type="text/plain" data-src="https://metrics.example.test/m.js"' +
  ' data-oc-resource="analytics-script" data-oc-category="analytics"' +
  ' data-oc-stores="local:an_*"></script>';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Analytics runs in the visitor's region until the visitor objects. */
const OPT_OUT: Partial<BootstrapOpenCookieOptions> = {
  globalPrivacyControl: { purposeIds: ["analytics"] },
  regionProfile: {
    optOutPurposeIds: ["analytics"],
    optOutRegions: ["US"],
    region: "US-CA",
  },
};

/** Longer than the pause before the tab compares what is stored. */
const COMPARED = 700;

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

/** One Web Storage that the site's tabs share. */
function sharedStorage() {
  const items = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return items.size;
    },
    clear: () => {
      items.clear();
    },
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
  return storage;
}

/** The shared storage with some of its methods changed for one tab. */
const altered = (
  shared: Storage,
  change: Partial<Pick<Storage, "getItem" | "setItem">>,
): Storage => Object.assign(Object.create(shared) as Storage, change);

function openPage(shared: Storage) {
  const window = new Window({ url: "https://shop.example.test/" });
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: shared,
  });
  window.document.body.innerHTML = ANALYTICS;
  const reload = vi
    .spyOn(window.location, "reload")
    .mockImplementation(() => undefined);
  cleanups.push(() => {
    window.close();
  });
  return {
    document: window.document as unknown as Document,
    /** The browser tells this tab that another page changed the storage. */
    hear: () => {
      window.dispatchEvent(new window.Event("storage"));
    },
    reload,
  };
}

const permitted = (client: OpenCookie) =>
  client.getSnapshot().runtime.permittedPurposeIds;

async function openTab(
  shared: Storage,
  options: Partial<BootstrapOpenCookieOptions> = {},
) {
  const page = openPage(shared);
  const { client, destroy, ready } = bootstrapOpenCookie({
    document: page.document,
    policyDefinition: POLICY,
    ...(options.store === undefined ? { storage: shared } : {}),
    ...options,
  });
  cleanups.push(destroy);
  await ready;
  await sleep(0);
  return { ...page, client, destroy };
}

/** Removes the stored decision when the client first announces `moment`. */
function removeWhen(
  shared: Storage,
  client: OpenCookie,
  moment: () => boolean,
) {
  const removal = { done: false };
  // The tab's own listener came first and reads the store in a later step.
  cleanups.push(
    client.subscribe(() => {
      if (removal.done || !moment()) return;
      removal.done = true;
      shared.removeItem(DECISION_KEY);
    }),
  );
  return removal;
}

/** The accepted choice is stored and announced. */
const accepted = (client: OpenCookie) => () =>
  client.getSnapshot().lastPersistenceStatus === "confirmed" &&
  permitted(client).length > 0;

const localStore = (
  storage: Pick<Storage, "getItem" | "removeItem" | "setItem">,
) =>
  createLocalStorageDecisionStore({
    key: DECISION_KEY,
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage,
  });

/** A store of the site's own, whose reads take a moment. */
const slowStore = (shared: Storage) => {
  const store = localStore(shared);
  return {
    ...store,
    read: async () => {
      await sleep(5);
      return store.read();
    },
  };
};

/** A site's own client in the binding the framework packages use. */
async function openBinding(
  shared: Storage,
  createStore: (
    storage: Pick<Storage, "getItem" | "removeItem" | "setItem">,
  ) => ReturnType<typeof localStore> = localStore,
) {
  const page = openPage(shared);
  page.document.body.innerHTML = "";
  const policy = definePolicy(POLICY);
  if (!policy.ok) throw new Error("The test policy must be valid.");
  const resources = defineResourcePolicy({
    policy: policy.policy,
    resources: [],
    services: [],
  });
  if (!resources.ok) throw new Error("The test resources must be valid.");
  let client: OpenCookie | undefined;
  const binding = createOpenCookieBrowserBinding({
    createClient: (ports) => {
      client = createOpenCookie({
        consentDurationMs: 86_400_000,
        idGenerator: ports.idGenerator,
        now: ports.now,
        policySnapshot: createPolicySnapshot({
          catalogueRevision: "catalogue-1",
          policy: policy.policy,
          policyVersion: "policy-1",
        }),
        reconcile: ports.reconcile,
        resourcePolicy: resources.resourcePolicy,
        store: createStore(ports.storage),
      });
      return client;
    },
  });
  const mounted = binding.mount({ document: page.document });
  cleanups.push(() => {
    mounted.destroy();
  });
  await mounted.ready;
  await sleep(0);
  if (client === undefined) throw new Error("The binding builds the client.");
  return { ...page, client };
}

/** The drop-in script, with the decision in Web Storage or in a cookie. */
async function openDropIn(shared: Storage, storage: "cookie" | "local") {
  const page = openPage(shared);
  const script = page.document.createElement("script");
  if (storage === "cookie") script.dataset["ocStorage"] = "cookie";
  const started = await startAutoBootstrapInTurns(
    page.document,
    script,
    storage === "local"
      ? { storage: shared }
      : {
          // The one cookie, kept where the tests remove the decision.
          cookieJar: {
            read: () => `other=1; ${shared.getItem(DECISION_KEY) ?? ""}`,
            write: (cookie) => {
              shared.setItem(DECISION_KEY, cookie.split(";")[0] ?? "");
            },
          },
        },
  );
  cleanups.push(() => {
    started.destroy();
  });
  await started.ready;
  await sleep(0);
  return { ...page, client: started.client };
}

describe("a stored decision removed while a tab announces its own choice", () => {
  it.each([
    ["the built-in storage", (shared: Storage) => openTab(shared)],
    [
      "a store of the site's own",
      (shared: Storage) => openTab(shared, { store: slowStore(shared) }),
    ],
    ["the framework binding", (shared: Storage) => openBinding(shared)],
    ["the drop-in", (shared: Storage) => openDropIn(shared, "local")],
    [
      "the drop-in and a cookie",
      (shared: Storage) => openDropIn(shared, "cookie"),
    ],
  ] as const)(
    "reloads instead of keeping what was accepted, with %s",
    async (_name, open) => {
      const shared = sharedStorage();
      const tab = await open(shared);
      const removal = removeWhen(shared, tab.client, accepted(tab.client));

      expect((await tab.client.acceptAll()).outcome).toBe("committed");
      await sleep(0);
      expect(removal.done).toBe(true);
      expect(shared.getItem(DECISION_KEY)).toBeNull();
      expect(tab.reload).not.toHaveBeenCalled();

      tab.hear();
      await sleep(COMPARED);

      expect(tab.reload).toHaveBeenCalledTimes(1);
    },
  );

  it("reloads instead of keeping what both choices allow, when the choice lost to another tab's", async () => {
    const shared = sharedStorage();
    const earlier = await openTab(shared);
    await earlier.client.savePreferences(["analytics"]);
    const tab = await openTab(shared);
    const other = await openTab(shared);
    await other.client.acceptAll();
    const removal = removeWhen(
      shared,
      tab.client,
      () => tab.client.getSnapshot().pendingGrant !== undefined,
    );

    expect((await tab.client.acceptAll()).outcome).toBe("pending");
    await sleep(0);
    expect(removal.done).toBe(true);
    expect(permitted(tab.client)).toEqual(["analytics"]);
    expect(tab.reload).not.toHaveBeenCalled();

    tab.hear();
    await sleep(COMPARED);

    expect(tab.reload).toHaveBeenCalledTimes(1);
  });
});

describe("an empty store that is no news", () => {
  it("does not reload over an objection, which would bring the region's default back", async () => {
    const shared = sharedStorage();
    const tab = await openTab(shared, OPT_OUT);
    expect(permitted(tab.client)).toEqual(["analytics"]);
    const { client } = tab;
    const removal = removeWhen(
      shared,
      client,
      () => client.getSnapshot().lastPersistenceStatus === "confirmed",
    );

    expect((await client.rejectAll()).outcome).toBe("committed");
    await sleep(0);
    expect(removal.done).toBe(true);
    expect(shared.getItem(DECISION_KEY)).toBeNull();
    // Objecting to a script that already ran reloads the page by itself.
    tab.reload.mockClear();
    tab.hear();
    await sleep(COMPARED);

    expect(tab.reload).not.toHaveBeenCalled();
    expect(permitted(client)).toEqual([]);
  });

  it("does not reload when the store cannot be read any more and nothing is permitted", async () => {
    const shared = sharedStorage();
    let written = false;
    const tab = await openTab(
      altered(shared, {
        getItem: (key) => {
          if (written && key === DECISION_KEY) throw new Error("No access.");
          return shared.getItem(key);
        },
        setItem: (key, value) => {
          shared.setItem(key, value);
          written ||= key === DECISION_KEY;
        },
      }),
    );

    expect((await tab.client.rejectAll()).outcome).toBe("degraded");
    expect(permitted(tab.client)).toEqual([]);
    tab.hear();
    await sleep(COMPARED);

    expect(tab.reload).not.toHaveBeenCalled();
  });

  it("leaves a page with its region's default alone, and stops comparing", async () => {
    const shared = sharedStorage();
    let reads = 0;
    const tab = await openTab(
      altered(shared, {
        getItem: (key) => {
          if (key === DECISION_KEY) reads += 1;
          return shared.getItem(key);
        },
      }),
      OPT_OUT,
    );
    expect(permitted(tab.client)).toEqual(["analytics"]);

    reads = 0;
    tab.hear();
    await sleep(COMPARED);

    expect(tab.reload).not.toHaveBeenCalled();
    expect(reads).toBe(1);
  });

  it("leaves a first visit alone when its store cannot be read any more, in the framework binding", async () => {
    const shared = sharedStorage();
    let broken = false;
    const tab = await openBinding(
      altered(shared, {
        getItem: (key) => {
          if (broken) throw new Error("No access.");
          return shared.getItem(key);
        },
      }),
    );
    broken = true;
    tab.hear();
    await sleep(COMPARED);

    expect(tab.reload).not.toHaveBeenCalled();
  });
});

describe("a region's default whose empty store cannot be read any more", () => {
  /** Reads fail while `broken` is set, in the browser's store or the site's. */
  async function openDefault(own: boolean) {
    const shared = sharedStorage();
    const state = { broken: false };
    const storage = altered(shared, {
      getItem: (key) => {
        if (state.broken) throw new Error("No access.");
        return shared.getItem(key);
      },
    });
    const store = localStore(shared);
    const read = () =>
      state.broken
        ? Promise.reject(new Error("The network failed."))
        : store.read();
    const tab = await openTab(shared, {
      ...OPT_OUT,
      ...(own ? { store: { ...store, read } } : { storage }),
    });
    expect(permitted(tab.client)).toEqual(["analytics"]);
    return { ...tab, state };
  }

  // Another tab may have stored an objection. The reload reads the store
  // again, and permits nothing optional while that fails.
  it.each([
    ["the site's own store", true],
    ["the browser's storage", false],
  ] as const)("reloads once with %s", async (_name, own) => {
    const tab = await openDefault(own);
    tab.state.broken = true;
    for (let times = 0; times < 2; times += 1) {
      tab.hear();
      await sleep(COMPARED);
    }

    expect(tab.reload).toHaveBeenCalledTimes(1);
  });

  it("stays when the store answers again before the tab compares", async () => {
    const tab = await openDefault(true);
    tab.state.broken = true;
    tab.hear();
    tab.state.broken = false;
    await sleep(COMPARED);

    expect(tab.reload).not.toHaveBeenCalled();
    expect(permitted(tab.client)).toEqual(["analytics"]);
  });
});

describe("a store of the site's own whose read fails", () => {
  /** The store, whose read number `failing` rejects. */
  const failingOnce = (shared: Storage, failing: number) => {
    const store = localStore(shared);
    const reads = { count: 0 };
    return {
      reads,
      store: {
        ...store,
        read: () => {
          reads.count += 1;
          return reads.count === failing
            ? Promise.reject(new Error("The network failed."))
            : store.read();
        },
      },
    };
  };
  /** A stored choice, and every tab that had one read fail while it started. */
  async function startedTabs() {
    const seed = sharedStorage();
    const earlier = await openTab(seed);
    await earlier.client.savePreferences(["analytics"]);
    const stored = seed.getItem(DECISION_KEY) ?? "";
    const open = async (failing: number) => {
      const shared = sharedStorage();
      shared.setItem(DECISION_KEY, stored);
      const { reads, store } = failingOnce(shared, failing);
      const tab = await openTab(shared, { store });
      await sleep(20);
      return { reads, shared, tab };
    };
    const whole = await open(0);
    const tabs = [];
    for (let read = 1; read <= whole.reads.count; read += 1) {
      // The page does not start when its client's own first read fails.
      const started = await open(read).catch(() => undefined);
      if (started && permitted(started.tab.client).length > 0) {
        tabs.push(started);
      }
    }
    expect(tabs.length).toBeGreaterThan(0);
    return tabs;
  }

  it("reloads once the decision is removed, whichever read failed at the start", async () => {
    const tabs = await startedTabs();
    for (const { shared, tab } of tabs) {
      shared.removeItem(DECISION_KEY);
      tab.hear();
    }
    await sleep(COMPARED);

    expect(tabs.map(({ tab }) => tab.reload.mock.calls.length)).toEqual(
      tabs.map(() => 1),
    );
  });

  it("deletes what the decision allowed when the tab ends after the removal", async () => {
    const tabs = await startedTabs();
    for (const { shared, tab } of tabs) {
      shared.setItem("an_id", "visitor-1");
      shared.removeItem(DECISION_KEY);
      tab.destroy();
    }
    await sleep(100);

    expect(tabs.map(({ shared }) => shared.getItem("an_id"))).toEqual(
      tabs.map(() => null),
    );
  });

  it.each([
    ["that does not see the store", false],
    ["whose client only clears an old key there", true],
  ] as const)(
    "does not reload over a narrower choice that could not be saved, in a binding %s",
    async (_name, oldKey) => {
      // The site keeps the decision where the binding has no key to look at.
      const own = sharedStorage();
      const seed = await openTab(own);
      await seed.client.acceptAll();
      const stored = own.getItem(DECISION_KEY);
      let full = false;
      const refuse = () => {
        if (full) throw new Error("The store takes no changes.");
      };
      const store = localStore({
        getItem: (key) => own.getItem(key),
        removeItem: (key) => {
          refuse();
          own.removeItem(key);
        },
        setItem: (key, value) => {
          refuse();
          own.setItem(key, value);
        },
      });
      const tab = await openBinding(sharedStorage(), (storage) => ({
        ...store,
        read: () => {
          if (oldKey) storage.removeItem("old-consent");
          return store.read();
        },
      }));
      expect(permitted(tab.client)).toEqual(PURPOSES);
      full = true;
      await tab.client.savePreferences(["analytics"]);
      expect(permitted(tab.client)).toEqual(["analytics"]);
      expect(own.getItem(DECISION_KEY)).toBe(stored);

      tab.hear();
      await sleep(COMPARED);

      // A reload would read the wider decision again.
      expect(tab.reload).not.toHaveBeenCalled();
    },
  );
});
