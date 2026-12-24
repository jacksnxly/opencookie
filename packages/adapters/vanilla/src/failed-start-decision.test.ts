import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type PolicyDefinition,
  type PolicySnapshot,
} from "@opencookie-dev/core";
import { projectConsentPolicy } from "@opencookie-dev/core/application";
import { recordConsentDecision } from "@opencookie-dev/core/domain";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie, mountOpenCookie } from "./index.js";

// A start that fails to read the stored decision settles the page as one that
// permits nothing. It announces nothing at the failure, but it follows the
// paths of a restored page from then on: a stored decision cleans up and is
// announced, and a settings link opens the choices.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const POLICY: PolicyDefinition = {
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

const STORES = { advertising: ["local:ad_*"], analytics: ["local:an_*"] };

interface Detail {
  permitted: string[];
  restored: boolean;
  revoked: string[];
}

/** A record that grants `purposeIds`, as the client could have stored. */
function granted(snapshot: PolicySnapshot, purposeIds: string[]) {
  const result = recordConsentDecision(
    undefined,
    projectConsentPolicy(snapshot),
    {
      decidedAt: 1_700_000_000_000,
      expiresAt: 1_700_000_000_000 + 86_400_000,
      grantedPurposeIds: purposeIds,
      method: "granular",
      recordId: "record-initial",
    },
  );
  if (!result.ok) throw new Error("Test decision must be valid.");
  return result.record;
}

interface Options {
  /** A record the client starts from, before it reads anything. */
  readonly initialRecord?: "analytics";
  /** A decision another tab stored before this page loaded. */
  readonly stored?: "grant" | "pending" | "refusal";
  /** Holds the page's broadcast port until `release` is called. */
  readonly hold?: boolean;
  /**
   * Holds the page's reconcile port until `release` is called, and each write
   * the page makes once that port heard a grant until this promise resolves.
   */
  readonly writes?: Promise<void>;
  /** The page's second read reports that the store cannot be read. */
  readonly unreadable?: boolean;
  /** Runs before each write of the page: holds it, or makes it fail. */
  readonly beforeWrite?: () => Promise<void>;
}

/** A page whose client cannot read its stored decision once, then can. */
function failedStart(options: Options = {}) {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML =
    '<main></main><footer><a href="#privacy" data-oc-open-preferences>Cookie settings</a></footer>';
  const document = window.document as unknown as Document;
  const reload = vi
    .spyOn(window.location, "reload")
    .mockImplementation(() => undefined);
  const posts: string[] = [];
  const RealChannel = globalThis.BroadcastChannel;
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: class extends RealChannel {
      override postMessage(message: string): void {
        posts.push(message);
        super.postMessage(message);
      }
    },
  });
  const policy = definePolicy(POLICY);
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const inner = createLocalStorageDecisionStore({
    key: "opencookie.consent",
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: window.localStorage,
  });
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
  if (!resourcePolicy.ok) throw new Error("Test resource policy invalid.");
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: policy.policy,
    policyVersion: "policy-1",
  });
  let reads = 0;
  let ids = 0;
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let heard = false;
  const create = (
    name: string,
    read: typeof inner.read,
    store: typeof inner = inner,
  ) =>
    createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${name}-${String((ids += 1))}`,
      ...(options.initialRecord === undefined
        ? {}
        : { initialRecord: granted(snapshot, ["analytics"]) }),
      now: () => 1_700_000_000_000,
      policySnapshot: snapshot,
      broadcast: () =>
        name === "page" && options.hold === true ? held : Promise.resolve(),
      reconcile: (effect) => {
        if (
          name !== "page" ||
          options.writes === undefined ||
          effect.runtime.permittedPurposeIds.length === 0
        ) {
          return Promise.resolve();
        }
        heard = true;
        return held;
      },
      resourcePolicy: resourcePolicy.resourcePolicy,
      store: {
        ...store,
        compareAndSet: async (...args) => {
          if (name === "page" && heard) await options.writes;
          if (name === "page") await options.beforeWrite?.();
          return store.compareAndSet(...args);
        },
        read,
      },
    });
  // The decision is stored just before the page's first read fails, as if
  // another tab had stored it while this page loaded.
  const client = create("page", async (...args) => {
    if ((reads += 1) === 2 && options.unreadable === true) {
      return { reason: "read-failed", status: "invalid" };
    }
    if (reads > 1) return inner.read(...args);
    if (options.stored !== undefined) await storeElsewhere(options.stored);
    throw new Error("The decision store is offline.");
  });
  const changes: Detail[] = [];
  document.addEventListener("opencookie:change", (event) => {
    changes.push((event as CustomEvent<Detail>).detail);
  });
  const mounted = mountOpenCookie({
    client,
    document,
    onError: () => undefined,
    purposeStores: STORES,
  });
  const dialog = () => document.querySelector("dialog");
  /** Stores a decision as another tab would, through a client of its own. */
  const storeElsewhere = async (decision: "grant" | "pending" | "refusal") => {
    // A pending choice is one whose staging write lands and whose activation
    // write throws, as a page that stopped mid-choice leaves it.
    let writes = 0;
    const store =
      decision === "pending"
        ? createLocalStorageDecisionStore({
            key: "opencookie.consent",
            schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
            storage: {
              getItem: (key) => window.localStorage.getItem(key),
              removeItem: (key) => {
                window.localStorage.removeItem(key);
              },
              setItem: (key, value) => {
                if ((writes += 1) >= 2) throw new Error("Write unavailable.");
                window.localStorage.setItem(key, value);
              },
            },
          })
        : inner;
    const other = create("other", (...args) => store.read(...args), store);
    await other.initialize();
    await (decision === "refusal"
      ? other.rejectAll()
      : other.savePreferences(["analytics"]));
  };
  return {
    changes,
    client,
    dialog,
    document,
    mounted,
    posts,
    release,
    reload,
    window,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a page whose start failed to read the stored decision", () => {
  it("deletes at once what a refused purpose's vendor wrote after the failure", async () => {
    const { client, mounted, reload, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");

    await client.rejectAll();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    mounted.destroy();
    window.close();
  });

  it("announces a grant stored after the failure, as not restored", async () => {
    const { changes, client, mounted, posts, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    await client.savePreferences(["analytics"]);
    await settle();

    expect(changes).toEqual([
      { permitted: ["analytics"], restored: false, revoked: [] },
    ]);
    expect(posts).toHaveLength(1);
    mounted.destroy();
    window.close();
  });

  it("announces nothing at the failure, nor for a refusal stored after it", async () => {
    const { changes, client, mounted, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    expect(changes).toEqual([]);

    await client.rejectAll();
    await settle();

    expect(changes).toEqual([]);
    mounted.destroy();
    window.close();
  });

  it("opens the choices from a settings link", async () => {
    const { dialog, document, mounted, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    const link = document.querySelector("[data-oc-open-preferences]");
    link?.dispatchEvent(
      new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    );
    await settle();

    expect(dialog()?.open).toBe(true);
    mounted.destroy();
    window.close();
  });
});

describe("a page whose start failed, until a read succeeds", () => {
  it("announces nothing for a record the client started from but never read", async () => {
    const { changes, dialog, document, mounted, window } = failedStart({
      initialRecord: "analytics",
    });
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    document.querySelector("[data-oc-open-preferences]")?.dispatchEvent(
      new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    );
    await settle();
    expect(dialog()?.open).toBe(true);
    dialog()
      ?.querySelector('[data-oc-action="close"]')
      ?.dispatchEvent(
        new window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      );
    await settle();

    expect(changes).toEqual([]);
    mounted.destroy();
    window.close();
  });
});

describe("a page whose start failed, once a later read succeeds", () => {
  it("announces the stored decision it restores, and tells no other tab", async () => {
    const { changes, client, mounted, posts, reload, window } = failedStart({
      stored: "grant",
    });
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    await client.refresh();
    await settle();

    expect(changes).toEqual([
      { permitted: ["analytics"], restored: false, revoked: [] },
    ]);
    expect(posts).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
    mounted.destroy();
    window.close();
  });

  it("deletes what an adopted refusal does not permit", async () => {
    const { client, mounted, window } = failedStart({ stored: "refusal" });
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");

    await client.refresh();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    mounted.destroy();
    window.close();
  });

  it("treats a choice made after the late read as any choice", async () => {
    const { changes, client, mounted, posts, reload, window } = failedStart({
      stored: "grant",
    });
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");

    await client.rejectAll();
    await settle();

    // Core narrows before it publishes the restored grant, so this tab never
    // permitted or allowed anything: there is nothing to announce or reload.
    expect(changes).toEqual([]);
    expect(posts).toHaveLength(1);
    expect(window.localStorage.getItem("an_1")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    mounted.destroy();
    window.close();
  });
});

describe("the browser runtime after a failed start", () => {
  it("deletes the declared storage when the visitor rejects once the store recovers", async () => {
    const window = new Window({ url: "https://app.example.test/" });
    window.document.body.innerHTML = "<main></main>";
    const document = window.document as unknown as Document;
    const reload = vi
      .spyOn(window.location, "reload")
      .mockImplementation(() => undefined);
    const inner = createLocalStorageDecisionStore({
      key: "opencookie.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: window.localStorage,
    });
    let reads = 0;
    const started = bootstrapOpenCookie({
      document,
      onError: () => undefined,
      policyDefinition: POLICY,
      purposeStores: STORES,
      store: {
        ...inner,
        read: (...args) =>
          (reads += 1) === 1
            ? Promise.reject(new Error("The decision store is offline."))
            : inner.read(...args),
      },
    });
    await expect(started.ready).rejects.toThrow();
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");

    await started.client.rejectAll();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    started.destroy();
    window.close();
  });
});

describe("a page whose start failed, when its late read restores a grant", () => {
  it("compares the next refusal against what the restored grant allowed", async () => {
    const { changes, client, mounted, reload, window } = failedStart({
      stored: "grant",
    });
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    await client.refresh();
    await settle();
    expect(changes).toEqual([
      { permitted: ["analytics"], restored: false, revoked: [] },
    ]);
    expect(reload).not.toHaveBeenCalled();

    await client.rejectAll();
    await settle();

    expect(changes.at(-1)).toEqual({
      permitted: [],
      restored: false,
      revoked: ["analytics"],
    });
    expect(reload).toHaveBeenCalledTimes(1);
    mounted.destroy();
    window.close();
  });

  it("keeps the storage of a stored pending grant it finds, while it is pending and after", async () => {
    const { client, mounted, window } = failedStart({ stored: "pending" });
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");
    const seen: (string | null)[] = [];
    client.subscribe(() => {
      seen.push(window.localStorage.getItem("an_1"));
    });

    await client.refresh();
    await settle();

    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((value) => value === "vendor-id")).toBe(true);
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    mounted.destroy();
    window.close();
  });
});

describe("the browser runtime, when a late adoption restores a grant", () => {
  const CONTAINER =
    '<script type="text/plain" data-src="https://tags.example.test/container.js" data-oc-resource="container" data-oc-category="analytics advertising" data-oc-match="any" data-oc-stores="advertising=local:_ad analytics=local:_an"></script>';
  const KEY = "opencookie.consent";

  it("reloads and deletes what the container declared for a purpose the next choice turns off", async () => {
    // Another tab's grant, stored through a page of its own.
    const elsewhere = new Window({ url: "https://app.example.test/" });
    elsewhere.document.body.innerHTML = "<main></main>";
    const seed = bootstrapOpenCookie({
      document: elsewhere.document as unknown as Document,
      policyDefinition: POLICY,
    });
    await seed.ready;
    await seed.client.savePreferences(["advertising", "analytics"]);
    await settle();
    const grant = elsewhere.localStorage.getItem(KEY);
    expect(grant).not.toBeNull();
    seed.destroy();
    elsewhere.close();

    const window = new Window({ url: "https://app.example.test/" });
    window.document.body.innerHTML = CONTAINER;
    const document = window.document as unknown as Document;
    const reload = vi
      .spyOn(window.location, "reload")
      .mockImplementation(() => undefined);
    const inner = createLocalStorageDecisionStore({
      key: KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: window.localStorage,
    });
    let reads = 0;
    const started = bootstrapOpenCookie({
      document,
      onError: () => undefined,
      policyDefinition: POLICY,
      store: {
        ...inner,
        read: (...args) =>
          (reads += 1) === 1
            ? Promise.reject(new Error("The decision store is offline."))
            : inner.read(...args),
      },
    });
    await expect(started.ready).rejects.toThrow();
    await settle();

    // The store recovers and the tab hears of the other tab's decision.
    window.localStorage.setItem(KEY, grant ?? "");
    window.dispatchEvent(new window.Event("storage"));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "advertising",
      "analytics",
    ]);
    expect(reload).not.toHaveBeenCalled();
    window.localStorage.setItem("_ad", "written by a tag");
    window.localStorage.setItem("_an", "written by a tag");

    await started.client.savePreferences(["analytics"]);
    await settle();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem("_ad")).toBeNull();
    expect(window.localStorage.getItem("_an")).toBe("written by a tag");
    started.destroy();
    window.close();
  });
});

describe("a page whose start failed, guards for the late read", () => {
  it("posts nothing and runs no hook when the late read resumes a pending grant", async () => {
    const { client, mounted, posts, reload, window } = failedStart({
      stored: "pending",
    });
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    await client.refresh();
    await settle();

    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(posts).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
    mounted.destroy();
    window.close();
  });

  it("posts a refusal made while the resumed grant is pending, and deletes", async () => {
    const { client, mounted, posts, release, window } = failedStart({
      hold: true,
      stored: "pending",
    });
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");

    void client.refresh();
    await settle();
    expect(client.getSnapshot().pendingGrant).toBeDefined();
    const refusal = client.rejectAll();
    release();
    await refusal;
    await settle();

    expect(posts).toHaveLength(1);
    expect(window.localStorage.getItem("an_1")).toBeNull();
    mounted.destroy();
    window.close();
  });

  it.each(["grant", "pending"] as const)(
    "posts only the choice made while the late read's %s is announced",
    async (stored) => {
      let write = (): void => undefined;
      const { client, mounted, posts, release, reload, window } = failedStart({
        stored,
        writes: new Promise((resolve) => {
          write = resolve;
        }),
      });
      await expect(mounted.ready).rejects.toThrow();
      await settle();

      void client.refresh();
      await settle();
      const saved = client.savePreferences(["advertising"]);
      await settle();
      // The settings open while the choice is still being written.
      client.openPreferences();
      await settle();
      expect(posts).toEqual([]);
      expect(reload).not.toHaveBeenCalled();

      release();
      write();
      await saved;
      await settle();
      expect(posts).toHaveLength(1);
      mounted.destroy();
      window.close();
    },
  );

  it.each([
    [
      "a refusal",
      (page: ReturnType<typeof failedStart>) => page.client.rejectAll(),
      [],
    ],
    [
      "a withdrawal",
      (page: ReturnType<typeof failedStart>) => page.client.withdrawConsent(),
      [],
    ],
    [
      "another choice",
      (page: ReturnType<typeof failedStart>) =>
        page.client.savePreferences(["advertising"]),
      ["advertising"],
    ],
  ] as const)(
    "does not announce the restored grant when %s and opening the settings fall in one turn",
    async (_name, choose, permitted) => {
      const page = failedStart({ stored: "grant", writes: Promise.resolve() });
      await expect(page.mounted.ready).rejects.toThrow();
      await settle();
      // The restored grant applies, and its cleanup port has not answered.
      void page.client.refresh();
      await settle();

      const choice = choose(page);
      page.client.openPreferences();
      await settle();
      page.release();
      await choice;
      await settle();

      expect(page.changes.map((change) => change.permitted)).toEqual(
        permitted.length ? [permitted] : [],
      );
      // Its reconcile port has heard the grant, so what it started must stop.
      expect(page.reload).toHaveBeenCalledTimes(1);
      page.mounted.destroy();
      page.window.close();
    },
  );

  it("announces the restored grant, and compares the next refusal with it, after a choice the client rejects", async () => {
    const page = failedStart({ stored: "grant", writes: Promise.resolve() });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();
    void page.client.refresh();
    await settle();

    const choice = page.client.savePreferences(["unknown-purpose"]);
    page.client.openPreferences();
    await expect(choice).resolves.toMatchObject({ outcome: "rejected" });
    page.release();
    await settle();
    expect(page.changes).toEqual([
      { permitted: ["analytics"], restored: false, revoked: [] },
    ]);
    expect(page.posts).toEqual([]);

    await page.client.rejectAll();
    await settle();

    expect(page.changes.at(-1)).toEqual({
      permitted: [],
      restored: false,
      revoked: ["analytics"],
    });
    expect(page.posts).toHaveLength(1);
    page.mounted.destroy();
    page.window.close();
  });

  it.each([
    [
      "Accept all",
      (page: ReturnType<typeof failedStart>) => page.client.acceptAll(),
      "granted,granted",
    ],
    [
      "Reject all",
      (page: ReturnType<typeof failedStart>) => page.client.rejectAll(),
      "denied,denied",
    ],
  ] as const)(
    "sends only the choice to other tabs when %s itself triggers the late read",
    async (_name, choose, answers) => {
      const page = failedStart({ stored: "grant" });
      await expect(page.mounted.ready).rejects.toThrow();
      await settle();

      await choose(page);
      await settle();

      expect(page.posts).toEqual([`record-other-1:2:${answers}`]);
      page.mounted.destroy();
      page.window.close();
    },
  );

  it("announces the restored grant once it applied when the settings open without a choice", async () => {
    const page = failedStart({ stored: "grant", writes: Promise.resolve() });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();
    void page.client.refresh();
    await settle();

    page.client.openPreferences();
    await settle();

    expect(page.changes.map((change) => change.permitted)).toEqual([
      ["analytics"],
    ]);
    page.release();
    page.mounted.destroy();
    page.window.close();
  });

  it("deletes what a refusal does not permit after a late restore", async () => {
    const { client, mounted, window } = failedStart({ stored: "grant" });
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    await client.refresh();
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");
    await settle();
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");

    await client.rejectAll();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    mounted.destroy();
    window.close();
  });

  it("adopts another tab's announcement once the store recovers", async () => {
    const { changes, mounted, posts, window } = failedStart({
      stored: "grant",
    });
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    const other = new BroadcastChannel("opencookie-decision");
    other.postMessage("record-other-1:1");
    await new Promise((resolve) => setTimeout(resolve, 600));
    other.close();

    expect(changes).toEqual([
      { permitted: ["analytics"], restored: false, revoked: [] },
    ]);
    expect(posts).toEqual([]);
    mounted.destroy();
    window.close();
  });
});

describe("a page that started from a record and whose first read failed", () => {
  type Page = ReturnType<typeof failedStart>;
  const refusals = {
    "Reject all": (page: Page) => page.client.rejectAll(),
    withdrawal: (page: Page) => page.client.withdrawConsent(),
    "Reject all and opening the settings": (page: Page) => {
      const choice = page.client.rejectAll();
      page.client.openPreferences();
      return choice;
    },
  };
  const cases = Object.keys(refusals).flatMap((name) =>
    [true, false].map((late) => [name as keyof typeof refusals, late] as const),
  );

  it.each(cases)(
    "reloads only once the refusal is stored (%s, late read under way: %s)",
    async (name, late) => {
      let write = (): void => undefined;
      const written = new Promise<void>((resolve) => {
        write = resolve;
      });
      const page = failedStart({
        beforeWrite: () => written,
        initialRecord: "analytics",
        stored: "grant",
        ...(late ? { writes: Promise.resolve() } : {}),
      });
      await expect(page.mounted.ready).rejects.toThrow();
      await settle();
      if (late) void page.client.refresh();
      await settle();

      const choice = refusals[name](page);
      await settle();
      expect(page.reload).not.toHaveBeenCalled();

      write();
      page.release();
      await choice;
      await settle();
      expect(page.reload).toHaveBeenCalledTimes(1);
      expect(page.posts).toHaveLength(1);
      page.mounted.destroy();
      page.window.close();
    },
  );

  it.each(cases)(
    "does not reload for a refusal that could not be stored, and does for the next one (%s, late read under way: %s)",
    async (name, late) => {
      let fails = true;
      const page = failedStart({
        beforeWrite: () =>
          fails ? Promise.reject(new Error("No write.")) : Promise.resolve(),
        initialRecord: "analytics",
        stored: "grant",
        ...(late ? { writes: Promise.resolve() } : {}),
      });
      await expect(page.mounted.ready).rejects.toThrow();
      await settle();
      if (late) void page.client.refresh();
      await settle();

      const choice = refusals[name](page);
      await settle();
      page.release();
      await choice;
      await settle();
      expect(page.reload).not.toHaveBeenCalled();

      fails = false;
      await page.client.rejectAll();
      await settle();
      expect(page.reload).toHaveBeenCalledTimes(1);
      page.mounted.destroy();
      page.window.close();
    },
  );

  it.each([true, false])(
    "reloads once a withdrawal made in the choices is stored (late read under way: %s)",
    async (late) => {
      const page = failedStart({
        initialRecord: "analytics",
        stored: "grant",
        ...(late ? { writes: Promise.resolve() } : {}),
      });
      await expect(page.mounted.ready).rejects.toThrow();
      await settle();
      if (late) void page.client.refresh();
      await settle();

      page.document
        .querySelector<HTMLElement>("[data-oc-open-preferences]")
        ?.click();
      await settle();
      const withdraw = page.document.querySelector<HTMLElement>(
        'dialog [data-oc-action="withdraw"]',
      );
      if (withdraw === null) throw new Error("The choices must be open.");
      withdraw.click();
      await settle();
      page.release();
      await settle();
      await settle();

      expect(page.client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
      expect(page.reload).toHaveBeenCalledTimes(1);
      page.mounted.destroy();
      page.window.close();
    },
  );

  it("settles, and reloads once, when the refusal it finds makes the visitor's own unnecessary", async () => {
    const page = failedStart({ initialRecord: "analytics", stored: "refusal" });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();

    await expect(page.client.rejectAll()).resolves.toMatchObject({
      outcome: "unchanged",
    });
    await settle();

    expect(page.client.getSnapshot().lastPersistenceStatus).toBeUndefined();
    expect(page.reload).toHaveBeenCalledTimes(1);
    page.mounted.destroy();
    page.window.close();
  });

  it("reloads when a withdrawal in the choices finds a refusal already stored", async () => {
    const page = failedStart({ initialRecord: "analytics", stored: "refusal" });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();
    page.document
      .querySelector<HTMLElement>("[data-oc-open-preferences]")
      ?.click();
    await settle();

    page.document
      .querySelector<HTMLElement>('dialog [data-oc-action="withdraw"]')
      ?.click();
    await settle();
    await settle();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.reload).toHaveBeenCalledTimes(1);
    page.mounted.destroy();
    page.window.close();
  });

  it.each(["rejectAll", "withdrawConsent"] as const)(
    "reloads only after %s has ended when nothing is stored",
    async (choose) => {
      let write = (): void => undefined;
      const written = new Promise<void>((resolve) => {
        write = resolve;
      });
      const page = failedStart({
        beforeWrite: () => written,
        initialRecord: "analytics",
      });
      await expect(page.mounted.ready).rejects.toThrow();
      await settle();

      const choice = page.client[choose]();
      if (choose === "rejectAll") await settle();
      expect(page.reload).not.toHaveBeenCalled();

      write();
      await choice;
      await settle();
      expect(page.reload).toHaveBeenCalledTimes(1);
      page.mounted.destroy();
      page.window.close();
    },
  );

  it("still judges the late read after a choice the client rejects", async () => {
    const page = failedStart({ initialRecord: "analytics", stored: "refusal" });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();

    await expect(
      page.client.savePreferences(["unknown-purpose"]),
    ).resolves.toMatchObject({ outcome: "rejected" });
    await settle();

    expect(page.reload).toHaveBeenCalledTimes(1);
    page.mounted.destroy();
    page.window.close();
  });

  it("reloads only once the refusal is stored when its own read fails too", async () => {
    let write = (): void => undefined;
    const written = new Promise<void>((resolve) => {
      write = resolve;
    });
    const page = failedStart({
      beforeWrite: () => written,
      initialRecord: "analytics",
      stored: "grant",
      unreadable: true,
    });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();

    const choice = page.client.rejectAll();
    await settle();
    expect(page.reload).not.toHaveBeenCalled();

    write();
    await choice;
    await settle();
    expect(page.client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
    expect(page.reload).toHaveBeenCalledTimes(1);
    page.mounted.destroy();
    page.window.close();
  });
});
