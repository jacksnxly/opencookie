import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type DecisionStore,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it } from "vitest";

import {
  bootstrapOpenCookie,
  createOpenCookieBrowserBinding,
} from "./index.js";

// A vendor can also run without a choice made on this page: a region's default
// permits it, or the page is mounted again after an earlier choice. A refusal
// stops it at once as well, while a slow store is still saving.

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site" }],
  purposes: [
    {
      dataCategoryIds: ["usage"],
      disclosure: "Uses analytics.",
      id: "analytics",
      operationIds: ["measure"],
      providerIds: ["site"],
      recipientIds: ["site"],
      retentionIds: ["year"],
    },
  ],
  recipients: [{ id: "site" }],
  retentions: [{ id: "year" }],
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const cleanups: (() => void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  await settle();
});

function testPage(frames = 1) {
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  document.body.innerHTML = Array.from(
    { length: frames },
    (_, index) =>
      `<iframe data-srcdoc="Vendor frame" data-oc-resource="analytics${index === 0 ? "" : String(index)}" data-oc-category="analytics"></iframe>`,
  ).join("");
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let slow = false;
  let waiting = false;
  cleanups.push(
    () => {
      window.close();
    },
    () => {
      release();
    },
  );
  return {
    document,
    frame: () => document.querySelector("iframe[data-oc-active-resource]"),
    makeStoreSlow: () => {
      slow = true;
    },
    saving: () => waiting,
    slowStore: (
      storage: Pick<Storage, "getItem" | "removeItem" | "setItem">,
    ) => {
      const store = createLocalStorageDecisionStore({
        key: "opencookie.consent",
        schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
        storage,
      });
      return {
        ...store,
        compareAndSet: async (expected, candidate) => {
          if (slow) {
            waiting = true;
            await gate;
          }
          return store.compareAndSet(expected, candidate);
        },
      } satisfies DecisionStore;
    },
    storage: window.localStorage as unknown as Storage,
  };
}

function optOutPage(broadcast?: () => Promise<void>, frames?: number) {
  const page = testPage(frames);
  const analytics: string[] = [];
  const started = bootstrapOpenCookie({
    ...(broadcast === undefined ? {} : { broadcast }),
    document: page.document,
    globalPrivacyControl: { purposeIds: ["analytics"] },
    googleConsentMode: {
      command: (_consent, _action, { analytics_storage }) => {
        analytics.push(analytics_storage);
      },
      purposeMapping: { analyticsStoragePurposeIds: ["analytics"] },
    },
    onError: () => undefined,
    policyDefinition: POLICY,
    regionProfile: {
      optOutPurposeIds: ["analytics"],
      optOutRegions: ["US"],
      region: "US-CA",
    },
    store: page.slowStore(page.storage),
  });
  cleanups.push(() => {
    started.destroy();
  });
  return { ...page, analytics, client: started.client, ready: started.ready };
}

function createBinding(page: ReturnType<typeof testPage>) {
  const defined = definePolicy(POLICY);
  if (!defined.ok) throw new Error("The policy is not valid.");
  const { policy } = defined;
  const resources = defineResourcePolicy({
    policy,
    resources: [
      {
        access: "optional",
        id: "analytics",
        purposeIds: ["analytics"],
        serviceId: "analytics",
      },
    ],
    services: [{ id: "analytics" }],
  });
  if (!resources.ok) throw new Error("The resource policy is not valid.");
  const { resourcePolicy } = resources;
  return createOpenCookieBrowserBinding({
    createClient: ({ idGenerator, now, reconcile, storage }) =>
      createOpenCookie({
        consentDurationMs: 86_400_000,
        idGenerator,
        now,
        policySnapshot: createPolicySnapshot({
          catalogueRevision: "catalogue",
          policy,
          policyVersion: "policy",
        }),
        reconcile,
        resourcePolicy,
        store: page.slowStore(storage),
      }),
  });
}

describe("a refusal of what runs without a choice, while its write is held", () => {
  it.each([
    ["has answered", () => Promise.resolve()],
    ["never answers", () => new Promise<void>(() => undefined)],
    ["fails", () => Promise.reject(new Error("The site's broadcast failed."))],
  ])(
    "stops a region's default when the site's broadcast %s",
    async (_answer, broadcast) => {
      const page = optOutPage(broadcast);
      await page.ready;
      await settle();
      expect(page.frame()).not.toBeNull();
      expect(page.analytics.at(-1)).toBe("granted");

      page.makeStoreSlow();
      void page.client.rejectAll();
      await settle();

      expect(page.saving()).toBe(true);
      expect(page.frame()).toBeNull();
      expect(page.analytics.at(-1)).toBe("denied");
    },
  );

  it("stops a region's default when the refusal comes while the page still starts", async () => {
    // Many frames keep the start busy after the first one runs.
    const page = optOutPage(() => new Promise(() => undefined), 24);
    page.makeStoreSlow();
    for (let turn = 0; page.frame() === null && turn < 1_000; turn += 1) {
      await Promise.resolve();
    }
    expect(page.frame()).not.toBeNull();
    void page.client.rejectAll();
    await page.ready;
    await settle();

    expect(page.saving()).toBe(true);
    expect(page.frame()).toBeNull();
    expect(page.analytics.at(-1)).toBe("denied");
  });

  it("stops a frame that a second mount started from the earlier choice", async () => {
    const page = testPage();
    const binding = createBinding(page);
    const first = binding.mount({ document: page.document });
    await first.ready;
    await binding.client.acceptAll();
    first.destroy();
    const second = binding.mount({ document: page.document });
    cleanups.push(() => {
      second.destroy();
    });
    await second.ready;
    expect(page.frame()).not.toBeNull();

    page.makeStoreSlow();
    void binding.client.withdrawConsent();
    await settle();

    expect(page.saving()).toBe(true);
    expect(page.frame()).toBeNull();
  });

  it("stops everything when a declaration it cannot read is added to a mounted page", async () => {
    const page = testPage();
    const binding = createBinding(page);
    const errors: unknown[] = [];
    const mounted = binding.mount({
      document: page.document,
      onError: (error) => {
        errors.push(error);
      },
    });
    cleanups.push(() => {
      mounted.destroy();
    });
    await mounted.ready;
    await binding.client.acceptAll();
    expect(page.frame()).not.toBeNull();

    // An element of a foreign namespace has no dataset.
    const foreign = page.document.createElementNS("urn:example", "script");
    foreign.setAttribute("data-oc-resource", "unknown");
    Object.defineProperty(foreign, "dataset", { value: undefined });
    page.document.body.append(foreign);
    await settle();

    expect(page.frame()).toBeNull();
    expect(errors).not.toEqual([]);
  });
});
