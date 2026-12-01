import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  bootstrapOpenCookieFromHead,
  mountOpenCookie,
  type BootstrapOpenCookieOptions,
} from "./index.js";
import { deleteStores, parsePurposeStores } from "./storage-cleanup.js";

// Storage declared for a purpose follows the purpose through every step of
// its life: a save that keeps it, a refusal once it is stored, a page whose
// stored decision cannot be read at all, another tab's narrowing, the head
// bootstrap, and a site whose error sink fails.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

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

const STORES = { advertising: ["local:ad_*"], analytics: ["local:an_*"] };

function page() {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  return { document: window.document as unknown as Document, window };
}

/** A tab wired by hand, whose decisions live in a store other tabs share. */
function tab(name: string, shared: Map<string, string>) {
  const window = new Window({ url: "https://app.example.test/" });
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: globalThis.BroadcastChannel,
  });
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const policy = definePolicy(TWO_PURPOSES);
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
  let sequence = 0;
  const client = createOpenCookie({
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
      key: "opencookie.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: {
        getItem: (key) => shared.get(key) ?? null,
        removeItem: (key) => {
          shared.delete(key);
        },
        setItem: (key, value) => {
          shared.set(key, value);
        },
      },
    }),
  });
  return { client, document: window.document as unknown as Document, window };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("storage declared for a purpose, through a decision's life", () => {
  it("is kept while a save keeps its purpose, and the narrowing still deletes first", async () => {
    const { document, window } = page();
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settle();
    window.localStorage.setItem("an_1", "{}");

    await started.client.acceptAll();
    await settle();
    expect(window.localStorage.getItem("an_1")).toBe("{}");

    window.localStorage.setItem("ad_1", "{}");
    const seen: (string | null)[][] = [];
    document.addEventListener("opencookie:change", () => {
      seen.push([
        window.localStorage.getItem("ad_1"),
        window.localStorage.getItem("an_1"),
      ]);
    });
    await started.client.savePreferences(["analytics"]);
    await settle();

    expect(seen[0]).toEqual([null, "{}"]);
    expect(window.localStorage.getItem("ad_1")).toBeNull();
    expect(window.localStorage.getItem("an_1")).toBe("{}");
    started.destroy();
    window.close();
  });

  it("is deleted again once a narrowing is stored, with what the vendor wrote while it stopped", async () => {
    const { document, window } = page();
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await started.ready;
    await started.client.acceptAll();
    await settle();
    document.addEventListener("opencookie:change", (event) => {
      const { revoked } = (event as CustomEvent<{ revoked: string[] }>).detail;
      if (revoked.includes("analytics")) {
        window.localStorage.setItem("an_1", "last write");
      }
    });

    await started.client.rejectAll();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    started.destroy();
    window.close();
  });

  it("is deleted when a refusal leaves the announced list as it was", async () => {
    const { document, window } = page();
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await started.ready;
    window.localStorage.setItem("an_1", "{}");

    await started.client.rejectAll();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    started.destroy();
    window.close();
  });

  it("is deleted when this tab adopts another tab's narrowing", async () => {
    const shared = new Map<string, string>();
    const site = tab("site", shared);
    const other = tab("other", shared);
    const siteMount = mountOpenCookie({
      client: site.client,
      document: site.document,
      purposeStores: STORES,
    });
    const otherMount = mountOpenCookie({
      client: other.client,
      document: other.document,
    });
    await Promise.all([siteMount.ready, otherMount.ready]);
    await other.client.acceptAll();
    await vi.waitFor(() => {
      expect(site.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
        "advertising",
        "analytics",
      ]);
    });
    site.window.localStorage.setItem("an_1", "{}");

    await other.client.rejectAll();
    await vi.waitFor(() => {
      expect(site.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    });

    expect(site.window.localStorage.getItem("an_1")).toBeNull();
    siteMount.destroy();
    otherMount.destroy();
    site.window.close();
    other.window.close();
  });

  it("is deleted when the stored decision cannot be read at all", async () => {
    const { document, window } = page();
    window.localStorage.setItem("an_1", "{}");
    const offline = (): Promise<never> =>
      Promise.reject(new Error("The decision store is offline."));
    const store: NonNullable<BootstrapOpenCookieOptions["store"]> = {
      clear: offline,
      clearIfCurrent: offline,
      compareAndSet: offline,
      read: offline,
    };

    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      store,
    });

    await expect(started.ready).rejects.toThrow();
    expect(window.localStorage.getItem("an_1")).toBeNull();
    started.destroy();
    window.close();
  });

  it("is deleted when the stored decision is unreadable", async () => {
    const { document, window } = page();
    window.localStorage.setItem("opencookie.consent", "not-json");
    window.localStorage.setItem("an_1", "{}");

    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await started.ready;
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    started.destroy();
    window.close();
  });

  it("is deleted through bootstrapOpenCookieFromHead", async () => {
    const { document, window } = page();
    window.localStorage.setItem("an_1", "{}");

    const started = await bootstrapOpenCookieFromHead({
      document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await started.ready;
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    started.destroy();
    window.close();
  });

  it("is refused through bootstrapOpenCookieFromHead with nothing mounted", async () => {
    const { document, window } = page();

    await expect(
      bootstrapOpenCookieFromHead({
        document,
        policyDefinition: TWO_PURPOSES,
        purposeStores: { analytics: ["cookie:*"] },
      }),
    ).rejects.toThrow(TypeError);
    expect(document.querySelector("[data-oc-root]")).toBeNull();
    window.close();
  });

  it("still announces the choice when the site's onError throws", async () => {
    const { document, window } = page();
    Object.defineProperty(window.document, "cookie", {
      configurable: true,
      get: () => "an_1=1",
      set: () => undefined,
    });
    const announced: string[][] = [];
    document.addEventListener("opencookie:change", (event) => {
      announced.push([
        ...(event as CustomEvent<{ permitted: string[] }>).detail.permitted,
      ]);
    });

    const started = bootstrapOpenCookie({
      document,
      onError: () => {
        throw new Error("The site's error sink failed.");
      },
      policyDefinition: TWO_PURPOSES,
      purposeStores: { analytics: ["cookie:an_*"] },
    });
    await started.ready;
    await settle();

    expect(announced).toEqual([[]]);
    started.destroy();
    window.close();
  });
});

describe("a name with a * inside it", () => {
  it.each([
    ["local:ph_*_posthog", "ph_posthog", "{}"],
    ["local:ph_*_posthog", "ph__posthog", null],
    ["local:a*c*c", "ac", "{}"],
    ["local:a*c*c", "acc", null],
    ["local:a*c*c", "abcxc", null],
  ])("%s leaves %s as %j", (token, name, expected) => {
    const { document, window } = page();
    window.localStorage.setItem(name, "{}");
    const stores =
      parsePurposeStores({ analytics: [token] }, ["analytics"]).get(
        "analytics",
      ) ?? [];

    deleteStores(document, stores, "analytics");

    expect(window.localStorage.getItem(name)).toBe(expected);
    window.close();
  });
});
