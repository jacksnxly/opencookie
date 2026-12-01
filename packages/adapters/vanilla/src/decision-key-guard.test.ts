import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "@opencookie-dev/core";
import { createCookieDecisionStore } from "@opencookie-dev/core/infrastructure";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  createOpenCookieBrowserBinding,
  type MountedOpenCookie,
} from "./index.js";
import {
  deleteStores,
  parseDeclaredStores,
  parsePurposeStores,
  type DeclaredStore,
} from "./storage-cleanup.js";

// OpenCookie keeps its decision under opencookie.consent or
// opencookie-consent, under any storageKey the bootstrap is given, or in a
// cookie a site names __Host-opencookie-consent or
// __Secure-opencookie-consent. No store a site declares may delete it:
// deleting a refusal asks the visitor again.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const SITE = "https://www.example.test/";
const DECISION_REFUSAL = /could match OpenCookie's own stored decision/u;

interface JarCookie {
  readonly domain: string;
  readonly hostOnly: boolean;
  readonly name: string;
  readonly path: string;
  readonly secure: boolean;
  readonly value: string;
}

// happy-dom's own jar keeps an emptied cookie on Max-Age=0 and lets a
// host-only write delete a Domain cookie, so it cannot show what a browser
// keeps. This jar, the one in purpose-stores.test.ts with values kept, holds
// each cookie's name, domain, host-only flag and path, and ignores a write a
// __Secure- or __Host- prefix forbids, as a browser does.
function installCookieJar(window: Window, initial: readonly string[]) {
  const url = new URL(window.location.href);
  const jar: JarCookie[] = [];
  const attribute = (attributes: readonly string[], key: string) =>
    attributes
      .find((part) => part.toLowerCase().startsWith(`${key.toLowerCase()}=`))
      ?.slice(key.length + 1);
  const write = (source: string) => {
    const [pair = "", ...attributes] = source
      .split(";")
      .map((part) => part.trim());
    // A pair without = is a value with an empty name (RFC 6265bis 5.6).
    const separator = pair.indexOf("=");
    const name = separator < 0 ? "" : pair.slice(0, separator);
    const domain = attribute(attributes, "Domain");
    const path = attribute(attributes, "Path") ?? "/";
    const secure = attributes.some((part) => part.toLowerCase() === "secure");
    if (
      domain !== undefined &&
      url.hostname !== domain &&
      !url.hostname.endsWith(`.${domain}`)
    ) {
      return;
    }
    if (
      (name.startsWith("__Secure-") || name.startsWith("__Host-")) &&
      !secure
    ) {
      return;
    }
    if (name.startsWith("__Host-") && (domain !== undefined || path !== "/")) {
      return;
    }
    const cookie: JarCookie = {
      domain: domain ?? url.hostname,
      hostOnly: domain === undefined,
      name,
      path,
      secure,
      value: pair.slice(separator + 1),
    };
    const index = jar.findIndex(
      (existing) =>
        existing.name === cookie.name &&
        existing.domain === cookie.domain &&
        existing.hostOnly === cookie.hostOnly &&
        existing.path === cookie.path,
    );
    if (index >= 0) jar.splice(index, 1);
    if (attribute(attributes, "Max-Age") !== "0") jar.push(cookie);
  };
  for (const cookie of initial) write(cookie);
  const visible = (cookie: JarCookie) =>
    (cookie.hostOnly
      ? url.hostname === cookie.domain
      : url.hostname === cookie.domain ||
        url.hostname.endsWith(`.${cookie.domain}`)) &&
    (cookie.path === "/" ||
      url.pathname === cookie.path ||
      url.pathname.startsWith(`${cookie.path}/`));
  Object.defineProperty(window.document, "cookie", {
    configurable: true,
    get: () =>
      jar
        .filter(visible)
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join("; "),
    set: (source: string) => {
      write(source);
    },
  });
  return {
    /** The cookies a browser keeps for the site's next page load. */
    kept: () =>
      jar.map((cookie) =>
        [
          `${cookie.name}=${cookie.value}`,
          `Path=${cookie.path}`,
          ...(cookie.hostOnly ? [] : [`Domain=${cookie.domain}`]),
          ...(cookie.secure ? ["Secure"] : []),
        ].join("; "),
      ),
    names: () => jar.map((cookie) => cookie.name).sort(),
  };
}

function page(markup = "<main></main>") {
  const window = new Window({ url: SITE });
  window.document.body.innerHTML = markup;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document: window.document as unknown as Document, window };
}

function changeEvents(document: Document): unknown[] {
  const events: unknown[] = [];
  document.addEventListener("opencookie:change", (event) => {
    events.push((event as CustomEvent<unknown>).detail);
  });
  return events;
}

// Runs `run` once and returns what it threw. It must throw, saying that the
// declaration could match the stored decision.
function refusalFrom(run: () => unknown): unknown {
  let thrown: unknown;
  expect(() => {
    try {
      run();
    } catch (error: unknown) {
      thrown = error;
      throw error;
    }
  }).toThrow(DECISION_REFUSAL);
  return thrown;
}

/** A browser binding whose client has the one analytics purpose. */
function binding() {
  const policy = definePolicy({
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
  });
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
          key: "site.consent",
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: ports.storage,
        }),
      }),
  });
}

/** The decision kept in a __Host- cookie on this page. */
function decisionCookie(document: Document) {
  return createCookieDecisionStore({
    hostname: document.location.hostname,
    jar: {
      read: () => document.cookie,
      write: (cookie) => {
        document.cookie = cookie;
      },
    },
    key: "__Host-opencookie-consent",
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    secure: true,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parsePurposeStores", () => {
  it.each([
    "cookie:__Host-opencookie*",
    "cookie:__Secure-opencookie*",
    "cookie:__Host-opencookie-consent",
    "cookie:__Secure-opencookie-consent",
    "cookie:__Host-*",
    "cookie:__Secure-open*",
  ])("refuses %s, which could match a prefixed decision cookie", (token) => {
    expect(
      refusalFrom(() =>
        parsePurposeStores({ analytics: [token] }, ["analytics"]),
      ),
    ).toBeInstanceOf(TypeError);
  });

  it.each([
    "cookie:__Host-ph_*",
    "cookie:_ga*",
    "cookie:ph_*_posthog",
    "local:ph_*_posthog",
    "cookie:__*",
    "cookie:_*",
  ])("still accepts %s; every cleanup keeps the decision from it", (token) => {
    expect(
      parsePurposeStores({ analytics: [token] }, ["analytics"]).get(
        "analytics",
      ),
    ).toHaveLength(1);
  });
});

describe("a purpose's store that could match a prefixed decision cookie", () => {
  it("is refused by bootstrapOpenCookie before anything mounts", async () => {
    const { document, window } = page();
    const changes = changeEvents(document);
    const mounted: MountedOpenCookie[] = [];
    try {
      expect(
        refusalFrom(() => {
          mounted.push(
            bootstrapOpenCookie({
              document,
              purposeStores: { analytics: ["cookie:__Host-opencookie*"] },
            }),
          );
        }),
      ).toBeInstanceOf(TypeError);
      await settle();
      expect(document.querySelector("[data-oc-root]")).toBeNull();
      expect(changes).toEqual([]);
    } finally {
      for (const started of mounted) started.destroy();
      window.close();
    }
  });

  it("is refused by the browser binding's mount before anything mounts", async () => {
    const { document, window } = page();
    const changes = changeEvents(document);
    const site = binding();
    const mounted: MountedOpenCookie[] = [];
    try {
      expect(
        refusalFrom(() => {
          mounted.push(
            site.mount({
              document,
              purposeStores: { analytics: ["cookie:__Secure-opencookie*"] },
            }),
          );
        }),
      ).toBeInstanceOf(TypeError);
      await settle();
      expect(document.querySelector("[data-oc-root]")).toBeNull();
      expect(changes).toEqual([]);
    } finally {
      for (const started of mounted) started.destroy();
      window.close();
    }
  });
});

describe("parseDeclaredStores", () => {
  it.each(["cookie:__Host-opencookie*", "cookie:opencookie*"])(
    "refuses %s, which could match the stored decision",
    (value) => {
      expect(refusalFrom(() => parseDeclaredStores(value))).toBeInstanceOf(
        TypeError,
      );
    },
  );

  it("still parses cookie:ph_*_posthog", () => {
    expect(parseDeclaredStores("cookie:ph_*_posthog")).toEqual([
      { kind: "cookie", name: "ph_*_posthog", prefix: false },
    ]);
  });
});

describe("deleteStores", () => {
  it("never deletes the stored decision, whatever it is handed", () => {
    const { document, window } = page();
    const jar = installCookieJar(window, [
      "__Host-opencookie-consent=1; Path=/; Secure",
      "__Secure-opencookie-consent=1; Path=/; Secure",
      "opencookie-consent=1; Path=/",
      "ph_x_posthog=1; Path=/",
    ]);
    window.localStorage.setItem("opencookie.consent", "{}");
    window.localStorage.setItem("site.consent", "{}");
    window.localStorage.setItem("ph_x", "{}");
    // Built directly, past the parsers: a name for every cookie and every key.
    const stores: readonly DeclaredStore[] = [
      { kind: "cookie", name: "__Host-opencookie-consent", prefix: false },
      { kind: "cookie", name: "__Secure-opencookie-consent", prefix: false },
      { kind: "cookie", name: "opencookie-consent", prefix: false },
      { kind: "cookie", name: "ph_x_posthog", prefix: false },
      { kind: "local", name: "opencookie.consent", prefix: false },
      { kind: "local", name: "site.consent", prefix: false },
      { kind: "local", name: "ph_x", prefix: false },
    ];

    expect(() => {
      deleteStores(
        document,
        stores,
        "analytics",
        (name) => name === "site.consent",
      );
    }).not.toThrow();

    expect(jar.names()).toEqual([
      "__Host-opencookie-consent",
      "__Secure-opencookie-consent",
      "opencookie-consent",
    ]);
    expect(window.localStorage.getItem("opencookie.consent")).toBe("{}");
    expect(window.localStorage.getItem("site.consent")).toBe("{}");
    expect(window.localStorage.getItem("ph_x")).toBeNull();
    window.close();
  });
});

describe("a refusal stored in a __Host- cookie", () => {
  // An analytics script whose data-oc-stores pattern also matches the
  // decision cookie.
  const DECLARED = [
    '<script type="text/plain" data-src="https://tracker.example.test/t.js"',
    ' data-oc-resource="tracker" data-oc-category="analytics"',
    ' data-oc-stores="cookie:__Host-opencookie*"></script>',
  ].join("");

  it("survives a later load, though an element declares a store that matches it", async () => {
    // However a page reports the declaration it refuses, by onError or by
    // rejecting ready, the refusal must stay stored.
    const reported: unknown[] = [];
    const onError = (error: unknown) => {
      reported.push(error);
    };

    // Load 1: the visitor rejects all. The page ends the way a single-page
    // app or a framework binding ends it, by destroying OpenCookie, which
    // cleans up what every blocked resource declares.
    const first = page(DECLARED);
    const firstJar = installCookieJar(first.window, []);
    const firstStarted = bootstrapOpenCookie({
      document: first.document,
      onError,
      store: decisionCookie(first.document),
    });
    await Promise.allSettled([firstStarted.ready]);
    await firstStarted.client.rejectAll();
    await settle();
    expect(firstJar.names()).toContain("__Host-opencookie-consent");
    firstStarted.destroy();
    await settle();
    const kept = firstJar.kept();
    first.window.close();

    // Load 2: a new page with the cookies the browser kept.
    const second = page(DECLARED);
    installCookieJar(second.window, kept);
    const secondStarted = bootstrapOpenCookie({
      document: second.document,
      onError,
      store: decisionCookie(second.document),
    });
    try {
      await Promise.allSettled([secondStarted.ready]);
      await settle();

      expect(secondStarted.client.getSnapshot()).toMatchObject({
        record: { method: "reject-all" },
      });
      expect(second.document.querySelector(".oc-bar")).toBeNull();
    } finally {
      secondStarted.destroy();
      second.window.close();
    }
  });
});
