import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type OpenCookie,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  mountOpenCookie,
  type VanillaOpenCookieLink,
  type VanillaOpenCookieMountOptions,
} from "./index.js";
import { assertBannerLinks } from "./mount.js";

// mountOpenCookie checks the banner's links while it is called, and the bar
// is built later, once the stored decision is read. The bar shows the links
// that were checked: a list, or a link, the site changes after the call
// changes nothing it shows.

afterEach(() => {
  vi.unstubAllGlobals();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const PRIVACY = "/privacy";
const SCRIPT = "javascript:alert(1)";

function validLinks(): VanillaOpenCookieLink[] {
  return [{ href: PRIVACY, label: "Privacy" }];
}

function scriptLinks(): VanillaOpenCookieLink[] {
  return [{ href: SCRIPT, label: "x" }];
}

function page() {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  return { document: window.document as unknown as Document, window };
}

function createClient(): OpenCookie {
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "measure" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Measures page use.",
        id: "analytics",
        label: "Statistics",
        operationIds: ["measure"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["thirteen-months"],
      },
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "thirteen-months" }],
  });
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: [],
    services: [],
  });
  if (!resourcePolicy.ok) {
    throw new Error("Test resource policy must be valid.");
  }
  // The decision is kept apart from the page's Web Storage.
  const stored = new Map<string, string>();
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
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
        getItem: (key) => stored.get(key) ?? null,
        removeItem: (key) => {
          stored.delete(key);
        },
        setItem: (key, value) => {
          stored.set(key, value);
        },
      },
    }),
  });
}

/** Every address in the banner's root that the mount-time check refuses. */
function refusedAddresses(document: Document): string[] {
  return [...document.querySelectorAll(".oc-root a[href]")].flatMap(
    (anchor) => {
      const href = anchor.getAttribute("href") ?? "";
      try {
        assertBannerLinks([{ href, label: "Link" }]);
        return [];
      } catch {
        return [href];
      }
    },
  );
}

interface LinksChange {
  /** The options mountOpenCookie is called with, holding the valid list. */
  readonly options: VanillaOpenCookieMountOptions;
  /** What the site does to its links once mountOpenCookie has returned. */
  readonly change: () => void;
}

const CHANGES: readonly (readonly [
  string,
  (client: OpenCookie, document: Document) => LinksChange,
])[] = [
  [
    "the site assigns its options a list with a script address",
    (client, document) => {
      const options: {
        client: OpenCookie;
        document: Document;
        links: readonly VanillaOpenCookieLink[];
      } = { client, document, links: validLinks() };
      return {
        change: () => {
          options.links = scriptLinks();
        },
        options,
      };
    },
  ],
  [
    "a links getter returns a script address once the call has returned",
    (client, document) => {
      let returned = false;
      return {
        change: () => {
          returned = true;
        },
        options: {
          client,
          document,
          get links() {
            return returned ? scriptLinks() : validLinks();
          },
        },
      };
    },
  ],
  [
    "the site replaces the list's link in place",
    (client, document) => {
      const links = validLinks();
      return {
        change: () => {
          links[0] = { href: SCRIPT, label: "x" };
        },
        options: { client, document, links },
      };
    },
  ],
  [
    "the site changes the link's address and label in place",
    (client, document) => {
      const link = { href: PRIVACY, label: "Privacy" };
      return {
        change: () => {
          link.href = SCRIPT;
          link.label = "x";
        },
        options: { client, document, links: [link] },
      };
    },
  ],
];

describe("the banner shows the links checked when it mounted", () => {
  it.each(CHANGES)("when %s", async (_name, links) => {
    const { document, window } = page();
    const { change, options } = links(createClient(), document);

    const mounted = mountOpenCookie(options);
    change();
    // The first bar is built after the call, once the decision is read.
    expect(document.querySelector(".oc-bar")).toBeNull();
    try {
      await mounted.ready;

      expect(
        [...document.querySelectorAll(".oc-bar a.oc-link")].map((anchor) => [
          anchor.getAttribute("href"),
          anchor.textContent,
        ]),
      ).toEqual([[PRIVACY, "Privacy"]]);
      expect(refusedAddresses(document)).toEqual([]);
    } finally {
      mounted.destroy();
      window.close();
    }
  });
});

describe("a mount without a document", () => {
  it("deletes purposeStores and adds the style nonce on the page's own document", async () => {
    const { document, window } = page();
    vi.stubGlobal("document", document);
    window.localStorage.setItem("vendor_id", "abc");
    const errors: unknown[] = [];

    const mounted = mountOpenCookie({
      client: createClient(),
      nonce: "n0",
      onError: (error) => {
        errors.push(error);
      },
      purposeStores: { analytics: ["local:vendor_id"] },
    });
    try {
      await mounted.ready;
      await settle();

      // A first visit permits nothing, so analytics' store is gone.
      expect({
        errors,
        nonce: document.head
          .querySelector("style[data-opencookie]")
          ?.getAttribute("nonce"),
        vendorId: window.localStorage.getItem("vendor_id"),
      }).toEqual({ errors: [], nonce: "n0", vendorId: null });
    } finally {
      mounted.destroy();
      window.close();
    }
  });
});
