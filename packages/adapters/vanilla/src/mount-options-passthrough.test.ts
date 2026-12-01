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
import { describe, expect, it } from "vitest";

import {
  mountOpenCookie,
  VANILLA_COPY_DE,
  VANILLA_COPY_EN,
  type VanillaOpenCookieLink,
  type VanillaOpenCookieMountOptions,
} from "./index.js";

// mountOpenCookie reads each option from the object the site passes, as 0.4.0
// did. An option a class instance holds as a getter, or one an options object
// inherits from its defaults, reaches the banner as an own property does. Only
// the copy chosen for the page's language and the resolved document are
// mountOpenCookie's own.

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

type PurposeStores = NonNullable<
  VanillaOpenCookieMountOptions["purposeStores"]
>;

const LINKS: readonly VanillaOpenCookieLink[] = [
  { href: "/privacy", label: "Privacy" },
];
const NONCE = "n0";
// A vendor key in Web Storage, which a refusal deletes.
const WEB_STORAGE: PurposeStores = { analytics: ["local:vendor_id"] };
// A cookie the page still reports after every deletion.
const UNDELETABLE_COOKIE: PurposeStores = { analytics: ["cookie:an_*"] };
// The options each shape below holds as getters or inherits.
const NOT_OWN = ["client", "links", "nonce", "onError", "purposeStores"];

/** What a site hands OpenCookie, before it shapes it into options. */
interface Site {
  readonly client: OpenCookie;
  readonly document: Document;
  readonly onError: (error: unknown) => void;
  readonly purposeStores: PurposeStores;
}

/** Options as a class: the document is a field, every other option a getter. */
class SiteOptions implements VanillaOpenCookieMountOptions {
  readonly document: Document;
  // A TypeScript private field is a plain property at run time.
  private readonly site: Site;

  constructor(site: Site) {
    this.document = site.document;
    this.site = site;
  }

  get client(): OpenCookie {
    return this.site.client;
  }

  get links(): readonly VanillaOpenCookieLink[] {
    return LINKS;
  }

  get nonce(): string {
    return NONCE;
  }

  get onError(): (error: unknown) => void {
    return this.site.onError;
  }

  get purposeStores(): PurposeStores {
    return this.site.purposeStores;
  }
}

/**
 * Options as a class that keeps them in #private fields, which its getters
 * and its onError method can read only on the instance itself.
 */
class PrivateSiteOptions implements VanillaOpenCookieMountOptions {
  readonly document: Document;
  readonly #client: OpenCookie;
  readonly #errors: unknown[] = [];
  readonly #links = LINKS;
  readonly #nonce = NONCE;
  readonly #report: (error: unknown) => void;
  readonly #stores: PurposeStores;

  constructor(site: Site) {
    this.document = site.document;
    this.#client = site.client;
    this.#report = site.onError;
    this.#stores = site.purposeStores;
  }

  get client(): OpenCookie {
    return this.#client;
  }

  get links(): readonly VanillaOpenCookieLink[] {
    return this.#links;
  }

  get nonce(): string {
    return this.#nonce;
  }

  get purposeStores(): PurposeStores {
    return this.#stores;
  }

  // Records the error in a #private field before reporting it, so it works
  // only when it is called on this instance.
  onError(error: unknown): void {
    this.#errors.push(error);
    this.#report(error);
  }
}

/** Options that hold only the document and inherit the rest from defaults. */
function inheritingOptions(site: Site): VanillaOpenCookieMountOptions {
  const defaults: VanillaOpenCookieMountOptions = {
    client: site.client,
    links: LINKS,
    nonce: NONCE,
    onError: site.onError,
    purposeStores: site.purposeStores,
  };
  return Object.assign(
    Object.create(defaults) as VanillaOpenCookieMountOptions,
    { document: site.document },
  );
}

function page(lang?: string) {
  const window = new Window({ url: "https://app.example.test/" });
  if (lang !== undefined) {
    window.document.documentElement.setAttribute("lang", lang);
  }
  window.document.body.innerHTML = "<main></main>";
  return { document: window.document as unknown as Document, window };
}

function createClient(): OpenCookie {
  const policy = definePolicy(TWO_PURPOSES);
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

async function expectEveryOptionToReachTheBanner(
  shape: (site: Site) => VanillaOpenCookieMountOptions,
): Promise<void> {
  const storagePage = page();
  const client = createClient();
  const options = shape({
    client,
    document: storagePage.document,
    onError: () => undefined,
    purposeStores: WEB_STORAGE,
  });
  expect(NOT_OWN.filter((name) => Object.hasOwn(options, name))).toEqual([]);

  const mounted = mountOpenCookie(options);
  await mounted.ready;

  expect({
    links: [...storagePage.document.querySelectorAll(".oc-bar a.oc-link")].map(
      (link) => [link.textContent, link.getAttribute("href")],
    ),
    nonce: storagePage.document
      .querySelector("style[data-opencookie]")
      ?.getAttribute("nonce"),
  }).toEqual({ links: [["Privacy", "/privacy"]], nonce: NONCE });

  storagePage.window.localStorage.setItem("vendor_id", "abc");
  await client.rejectAll();
  await settle();

  expect(storagePage.window.localStorage.getItem("vendor_id")).toBeNull();
  mounted.destroy();
  storagePage.window.close();

  // A second page, whose declared cookie survives every deletion.
  const cookiePage = page();
  Object.defineProperty(cookiePage.window.document, "cookie", {
    configurable: true,
    get: () => "an_1=1",
    set: () => undefined,
  });
  const errors: unknown[] = [];
  const cookieMount = mountOpenCookie(
    shape({
      client: createClient(),
      document: cookiePage.document,
      onError: (error) => {
        errors.push(error);
      },
      purposeStores: UNDELETABLE_COOKIE,
    }),
  );
  await cookieMount.ready;
  await settle();

  expect(errors).toHaveLength(1);
  expect(String(errors[0])).toContain("an_1");
  cookieMount.destroy();
  cookiePage.window.close();
}

describe("mountOpenCookie reads each option from the site's object", () => {
  it("a class instance's getter options reach the banner", async () => {
    await expectEveryOptionToReachTheBanner((site) => new SiteOptions(site));
  });

  it("options inherited from a defaults object reach the banner", async () => {
    await expectEveryOptionToReachTheBanner(inheritingOptions);
  });

  it("a copy list given through a getter is still chosen by the page language", async () => {
    const { document, window } = page("de");
    const mounted = mountOpenCookie({
      client: createClient(),
      get copy() {
        return [VANILLA_COPY_EN, VANILLA_COPY_DE];
      },
      document,
    });
    await mounted.ready;

    expect(document.querySelector(".oc-bar-title")?.textContent).toBe(
      VANILLA_COPY_DE.title,
    );
    mounted.destroy();
    window.close();
  });

  it("a class whose getters and onError read #private fields works", async () => {
    await expectEveryOptionToReachTheBanner(
      (site) => new PrivateSiteOptions(site),
    );
  });
});
