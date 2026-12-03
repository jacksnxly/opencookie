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

import {
  bootstrapOpenCookie,
  createOpenCookieBrowserBinding,
} from "./index.js";

// A destroy is not a withdrawal: it cleans up only the resources the client's
// current decision does not allow, and leaves a granted vendor's declared
// storage and running script as they are.

const settle = async () => {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: ["advertising", "analytics"].map((id) => ({
    dataCategoryIds: ["usage-event"],
    disclosure: `Uses ${id}.`,
    id,
    label: id,
    operationIds: ["measure"],
    providerIds: ["site-operator"],
    recipientIds: ["site-operator"],
    retentionIds: ["thirteen-months"],
  })) as unknown as PolicyDefinition["purposes"],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

const SCRIPTS =
  '<script type="text/plain" data-oc-resource="analytics-script" data-oc-category="analytics" data-src="/a.js" data-oc-stores="local:an_*"></script>' +
  '<script type="text/plain" data-oc-resource="advertising-script" data-oc-category="advertising" data-src="/b.js" data-oc-stores="local:ad_*"></script>';

function page() {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = `<main></main>${SCRIPTS}`;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document: window.document as unknown as Document, window };
}

function binding(
  wrap: (client: OpenCookie) => OpenCookie = (client) => client,
  decisionKey = "site.consent",
) {
  const policy = definePolicy(POLICY);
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
        id: "advertising-script",
        purposeIds: ["advertising"],
        serviceId: "advertising-service",
      },
    ],
    services: [{ id: "advertising-service" }, { id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) throw new Error("Test resource policy invalid.");
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: policy.policy,
    policyVersion: "policy-1",
  });
  return createOpenCookieBrowserBinding({
    createClient: (ports) =>
      wrap(
        createOpenCookie({
          consentDurationMs: 86_400_000,
          idGenerator: ports.idGenerator,
          now: ports.now,
          policySnapshot: snapshot,
          reconcile: ports.reconcile,
          resourcePolicy: resourcePolicy.resourcePolicy,
          store: createLocalStorageDecisionStore({
            key: decisionKey,
            schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
            storage: ports.storage,
          }),
        }),
      ),
  });
}

/** An earlier page load whose visitor granted analytics only. */
async function storeAnalyticsGrant(document: Document, window: Window) {
  const first = binding();
  const mounted = first.mount({ document });
  await mounted.ready;
  await first.client.savePreferences(["analytics"]);
  await settle();
  expect(window.localStorage.getItem("site.consent")).toContain("analytics");
  mounted.destroy();
  await settle();
  // A new page load: the declarations are blocked again.
  document.body.innerHTML = `<main></main>${SCRIPTS}`;
}

const activeScripts = (document: Document, resourceId: string) =>
  document.querySelectorAll(`script[data-oc-active-resource="${resourceId}"]`);

/** Counts every active script inserted for a resource. */
function countInsertions(document: Document, resourceId: string) {
  let inserted = 0;
  const record = (mutations: readonly MutationRecord[]): void => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (
          node.nodeType === 1 &&
          (node as Element).getAttribute("data-oc-active-resource") ===
            resourceId
        ) {
          inserted += 1;
        }
      }
    }
  };
  const observer = new (
    document.defaultView as unknown as {
      MutationObserver: typeof MutationObserver;
    }
  ).MutationObserver(record);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  return {
    stop: () => {
      observer.disconnect();
    },
    take: () => {
      record(observer.takeRecords());
      return inserted;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("destroying the browser binding", () => {
  it("keeps a granted purpose's declared storage and its running script when the binding is destroyed", async () => {
    const { document, window } = page();
    await storeAnalyticsGrant(document, window);

    const mounted = binding().mount({ document, onError: () => undefined });
    await mounted.ready;
    await settle();
    expect(activeScripts(document, "analytics-script")).toHaveLength(1);
    window.localStorage.setItem("an_1", "vendor-id");

    mounted.destroy();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(activeScripts(document, "analytics-script")).toHaveLength(0);
    window.close();
  });

  it("deletes a refused purpose's declared storage when the binding is destroyed", async () => {
    const { document, window } = page();
    await storeAnalyticsGrant(document, window);

    const mounted = binding().mount({ document, onError: () => undefined });
    await mounted.ready;
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");
    window.localStorage.setItem("ad_1", "vendor-id");

    mounted.destroy();
    await settle();

    expect(window.localStorage.getItem("ad_1")).toBeNull();
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    window.close();
  });

  it("keeps the live mount's grant when a destroyed first mount cleans up late, as React's StrictMode does", async () => {
    const { document, window } = page();
    await storeAnalyticsGrant(document, window);
    const insertions = countInsertions(document, "analytics-script");

    const shared = binding();
    const first = shared.mount({ document, onError: () => undefined });
    first.destroy();
    const second = shared.mount({ document, onError: () => undefined });
    await second.ready;
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");
    await settle();

    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(activeScripts(document, "analytics-script")).toHaveLength(1);
    expect(insertions.take()).toBe(1);

    insertions.stop();
    second.destroy();
    window.close();
  });

  it("deletes a purpose's declared storage when its grant was withdrawn before the destroy", async () => {
    const { document, window } = page();
    await storeAnalyticsGrant(document, window);

    const shared = binding();
    const mounted = shared.mount({ document, onError: () => undefined });
    await mounted.ready;
    await settle();
    await shared.client.savePreferences([]);
    await settle();
    window.localStorage.setItem("an_2", "vendor-id");

    mounted.destroy();
    await settle();

    expect(window.localStorage.getItem("an_2")).toBeNull();
    window.close();
  });
});

describe("destroying the handle bootstrapOpenCookie returns", () => {
  it("keeps a granted purpose's declared storage when the handle mount() returns is destroyed", async () => {
    const { document, window } = page();
    const first = bootstrapOpenCookie({ document, policyDefinition: POLICY });
    await first.ready;
    await first.client.savePreferences(["analytics"]);
    await settle();
    first.destroy();
    await settle();
    document.body.innerHTML = `<main></main>${SCRIPTS}`;

    const started = bootstrapOpenCookie({ document, policyDefinition: POLICY });
    await started.ready;
    await settle();
    expect(activeScripts(document, "analytics-script")).toHaveLength(1);
    window.localStorage.setItem("an_1", "vendor-id");

    started.destroy();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(activeScripts(document, "analytics-script")).toHaveLength(0);
    window.close();
  });
});

const TAG_MANAGER =
  '<script type="text/plain" data-src="/tm.js" data-oc-resource="tag-manager" data-oc-category="analytics advertising" data-oc-match="any" data-oc-stores="analytics=local:an_* advertising=local:ad_*"></script>';

const BOOTSTRAP_POLICY: PolicyDefinition = {
  ...POLICY,
  categories: [{ id: "optional", purposeIds: ["advertising", "analytics"] }],
  presentationRootCategoryIds: ["optional"],
};

describe("what a destroy keeps of an allowed resource", () => {
  it("deletes a refused purpose's stores of an allowed resource on destroy", async () => {
    const window = new Window({ url: "https://app.example.test/" });
    window.document.body.innerHTML = `<main></main>${TAG_MANAGER}`;
    const document = window.document as unknown as Document;
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: BOOTSTRAP_POLICY,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settle();
    expect(activeScripts(document, "tag-manager")).toHaveLength(1);
    window.localStorage.setItem("an_1", "vendor-id");
    window.localStorage.setItem("ad_1", "vendor-id");

    started.destroy();
    await settle();

    expect(window.localStorage.getItem("ad_1")).toBeNull();
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    window.close();
  });

  it("keeps nothing when another tab changed the decision just before the destroy", async () => {
    const { document, window } = page();
    await storeAnalyticsGrant(document, window);
    const other = new Window({ url: "https://app.example.test/" });
    const otherDocument = other.document as unknown as Document;
    otherDocument.body.innerHTML = `<main></main>${SCRIPTS}`;
    const withdrawing = binding();
    const otherMount = withdrawing.mount({ document: otherDocument });
    await otherMount.ready;
    await withdrawing.client.savePreferences([]);
    await settle();
    const withdrawal = other.localStorage.getItem("site.consent");
    expect(withdrawal).not.toBeNull();

    const mounted = binding().mount({ document, onError: () => undefined });
    await mounted.ready;
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");
    // Another tab's write reaches this tab with no storage event yet.
    window.localStorage.setItem("site.consent", withdrawal ?? "");

    mounted.destroy();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    otherMount.destroy();
    other.close();
    window.close();
  });

  it("deletes declared storage when the snapshot cannot be read at destroy", async () => {
    const { document, window } = page();
    await storeAnalyticsGrant(document, window);
    let broken = false;
    const shared = binding((client) => ({
      ...client,
      getSnapshot: () => {
        if (broken) throw new Error("unreadable");
        return client.getSnapshot();
      },
    }));
    const mounted = shared.mount({ document, onError: () => undefined });
    await mounted.ready;
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");
    broken = true;

    mounted.destroy();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    window.close();
  });

  it("keeps the client's decision when the snapshot cannot be read at destroy", async () => {
    const { document, window } = page();
    let broken = false;
    const shared = binding(
      (client) => ({
        ...client,
        getSnapshot: () => {
          if (broken) throw new Error("unreadable");
          return client.getSnapshot();
        },
      }),
      "an_consent",
    );
    const replaced = shared.mount({ document, onError: () => undefined });
    await replaced.ready;
    await shared.client.savePreferences(["analytics"]);
    await settle();
    const decision = window.localStorage.getItem("an_consent");
    expect(decision).toContain("analytics");
    window.localStorage.setItem("an_1", "vendor-id");
    broken = true;

    replaced.destroy();
    await settle();

    expect(window.localStorage.getItem("an_consent")).toBe(decision);
    expect(window.localStorage.getItem("an_1")).toBeNull();
    window.close();
  });

  it("deletes nothing and reports the error when destroyed before the first read while the snapshot cannot be read", async () => {
    const { document, window } = page();
    const earlier = binding(undefined, "an_consent");
    const earlierMount = earlier.mount({ document });
    await earlierMount.ready;
    await earlier.client.savePreferences(["analytics"]);
    await settle();
    const decision = window.localStorage.getItem("an_consent");
    expect(decision).toContain("analytics");
    earlierMount.destroy();
    await settle();
    document.body.innerHTML = `<main></main>${SCRIPTS}`;
    const failure = new Error("unreadable");
    const errors: unknown[] = [];
    let broken = false;
    const shared = binding(
      (client) => ({
        ...client,
        getSnapshot: () => {
          if (broken) throw failure;
          return client.getSnapshot();
        },
      }),
      "an_consent",
    );

    const mounted = shared.mount({
      document,
      onError: (error) => errors.push(error),
    });
    broken = true;
    mounted.destroy();
    await mounted.ready.catch((error: unknown) => errors.push(error));
    await settle();

    expect(window.localStorage.getItem("an_consent")).toBe(decision);
    expect(errors).toContain(failure);
    window.close();
  });

  it("keeps an allowed resource's storage by the decision the page last applied when its declaration leaves with the destroy", async () => {
    const { document, window } = page();
    await storeAnalyticsGrant(document, window);
    const other = new Window({ url: "https://app.example.test/" });
    const otherDocument = other.document as unknown as Document;
    otherDocument.body.innerHTML = `<main></main>${SCRIPTS}`;
    const withdrawing = binding();
    const otherMount = withdrawing.mount({ document: otherDocument });
    await otherMount.ready;
    await withdrawing.client.savePreferences([]);
    await settle();
    const withdrawal = other.localStorage.getItem("site.consent");
    expect(withdrawal).not.toBeNull();

    const mounted = binding().mount({ document, onError: () => undefined });
    await mounted.ready;
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");
    window.localStorage.setItem("site.consent", withdrawal ?? "");

    mounted.destroy();
    for (const node of document.querySelectorAll("script")) node.remove();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    otherMount.destroy();
    other.close();
    window.close();
  });

  it("keeps an allowed iframe's declared storage on destroy and deletes a refused one's", async () => {
    const { document, window } = page();
    document.body.innerHTML =
      '<main></main><iframe data-oc-resource="analytics-script" data-oc-category="analytics" data-src="/a.html" data-oc-stores="local:an_*"></iframe>' +
      '<iframe data-oc-resource="advertising-script" data-oc-category="advertising" data-src="/b.html" data-oc-stores="local:ad_*"></iframe>';
    const first = binding();
    const mounted0 = first.mount({ document });
    await mounted0.ready;
    await first.client.savePreferences(["analytics"]);
    await settle();
    mounted0.destroy();
    await settle();
    document.body.innerHTML =
      '<main></main><iframe data-oc-resource="analytics-script" data-oc-category="analytics" data-src="/a.html" data-oc-stores="local:an_*"></iframe>' +
      '<iframe data-oc-resource="advertising-script" data-oc-category="advertising" data-src="/b.html" data-oc-stores="local:ad_*"></iframe>';
    const mounted = binding().mount({ document, onError: () => undefined });
    await mounted.ready;
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");
    window.localStorage.setItem("ad_1", "vendor-id");

    mounted.destroy();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(window.localStorage.getItem("ad_1")).toBeNull();
    window.close();
  });
});
