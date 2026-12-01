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
  createOpenCookieBrowserBinding,
} from "./index.js";

// purposeStores is an object keyed by purpose at every entry point, and a
// binding whose client keeps its decision under a key of its own never deletes
// that key, though a declared pattern matches it.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    {
      dataCategoryIds: ["usage-event"],
      disclosure: "Uses analytics.",
      id: "analytics",
      label: "Analytics",
      operationIds: ["measure"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["thirteen-months"],
    },
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

function page() {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document: window.document as unknown as Document, window };
}

/** A binding whose client keeps its decision under the site's own key. */
function binding(key: string) {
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
    ],
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) {
    throw new Error("Test resource policy must be valid.");
  }
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: policy.policy,
    policyVersion: "policy-1",
  });
  return createOpenCookieBrowserBinding({
    createClient: (ports) =>
      createOpenCookie({
        consentDurationMs: 86_400_000,
        idGenerator: ports.idGenerator,
        now: ports.now,
        policySnapshot: snapshot,
        reconcile: async (effect, context) => {
          await ports.reconcile(effect, context);
        },
        resourcePolicy: resourcePolicy.resourcePolicy,
        store: createLocalStorageDecisionStore({
          key,
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: ports.storage,
        }),
      }),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

const NOT_AN_OBJECT: readonly (readonly [string, unknown])[] = [
  ["a Map", new Map([["analytics", ["local:an_*"]]])],
  ["an array of entries", [["analytics", ["local:an_*"]]]],
  ["an empty array", []],
  ["a number", 42],
  ["true", true],
  ["a string", "analytics"],
  ["null", null],
];

describe("purposeStores that is not an object keyed by purpose", () => {
  it.each(NOT_AN_OBJECT)(
    "is refused by the bootstrap before anything mounts: %s",
    (_, purposeStores) => {
      const { document, window } = page();

      expect(() =>
        bootstrapOpenCookie({
          document,
          policyDefinition: POLICY,
          purposeStores: purposeStores as never,
        }),
      ).toThrow(
        new TypeError("purposeStores must be an object keyed by purpose."),
      );
      expect(document.querySelector("[data-oc-root]")).toBeNull();
      window.close();
    },
  );

  it.each(NOT_AN_OBJECT)(
    "is refused by the binding's mount before anything mounts: %s",
    (_, purposeStores) => {
      const { document, window } = page();

      expect(() =>
        binding("site.consent").mount({
          document,
          purposeStores: purposeStores as never,
        }),
      ).toThrow(
        new TypeError("purposeStores must be an object keyed by purpose."),
      );
      expect(document.querySelector("[data-oc-root]")).toBeNull();
      window.close();
    },
  );
});

describe("a binding whose client keeps its decision under its own key", () => {
  const STORES = { analytics: ["local:site.*"] };

  it("keeps a refusal stored under that key, and deletes the rest of what the pattern matches", async () => {
    const { document, window } = page();
    const site = binding("site.consent");
    const mounted = site.mount({ document, purposeStores: STORES });
    await mounted.ready;
    window.localStorage.setItem("site.analytics-id", "vendor-id");

    await site.client.rejectAll();
    await settle();

    expect(window.localStorage.getItem("site.analytics-id")).toBeNull();
    expect(window.localStorage.getItem("site.consent")).toContain(
      '"reject-all"',
    );
    mounted.destroy();
    window.close();
  });

  it("keeps it on the next page load, which deletes what the vendor wrote again", async () => {
    const { document, window } = page();
    const first = binding("site.consent");
    const firstMount = first.mount({ document, purposeStores: STORES });
    await firstMount.ready;
    await first.client.rejectAll();
    await settle();
    firstMount.destroy();
    window.localStorage.setItem("site.analytics-id", "vendor-id");

    const next = binding("site.consent").mount({
      document,
      purposeStores: STORES,
    });
    await next.ready;
    await settle();

    expect(window.localStorage.getItem("site.analytics-id")).toBeNull();
    expect(window.localStorage.getItem("site.consent")).toContain(
      '"reject-all"',
    );
    expect(document.querySelector(".oc-bar")).toBeNull();
    next.destroy();
    window.close();
  });
});
