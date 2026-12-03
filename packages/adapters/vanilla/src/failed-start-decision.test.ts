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
  readonly stored?: "grant" | "refusal";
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
  const create = (name: string, read: typeof inner.read) =>
    createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${name}-${String((ids += 1))}`,
      ...(options.initialRecord === undefined
        ? {}
        : { initialRecord: granted(snapshot, ["analytics"]) }),
      now: () => 1_700_000_000_000,
      policySnapshot: snapshot,
      reconcile: () => Promise.resolve(),
      resourcePolicy: resourcePolicy.resourcePolicy,
      store: { ...inner, read },
    });
  // The decision is stored just before the page's first read fails, as if
  // another tab had stored it while this page loaded.
  const client = create("page", async (...args) => {
    if ((reads += 1) > 1) return inner.read(...args);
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
  const storeElsewhere = async (decision: "grant" | "refusal") => {
    const other = create("other", (...args) => inner.read(...args));
    await other.initialize();
    await (decision === "grant"
      ? other.savePreferences(["analytics"])
      : other.rejectAll());
  };
  return {
    changes,
    client,
    dialog,
    document,
    mounted,
    posts,
    reload,
    window,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a page whose start failed to read the stored decision", () => {
  it("deletes at once what a refused purpose's vendor wrote after the failure", async () => {
    const { client, mounted, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");

    await client.rejectAll();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    mounted.destroy();
    window.close();
  });

  it("announces a grant stored after the failure, as not restored", async () => {
    const { changes, client, mounted, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    await client.savePreferences(["analytics"]);
    await settle();

    expect(changes).toEqual([
      { permitted: ["analytics"], restored: false, revoked: [] },
    ]);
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
