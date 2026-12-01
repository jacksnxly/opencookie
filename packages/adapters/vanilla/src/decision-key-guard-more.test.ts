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
import { afterEach, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  mountOpenCookie,
  type MountedOpenCookie,
} from "./index.js";

// The stored decision survives what decision-key-guard.test.ts leaves out:
// full navigations that never destroy OpenCookie, mountOpenCookie, and an
// element whose declaration matches the bootstrap's storageKey. The helpers
// are copied from that file.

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

/** What a page left in localStorage, which a browser keeps for the origin. */
function keptStorage(window: Window): readonly (readonly [string, string])[] {
  const entries: (readonly [string, string])[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    const value = key === null ? null : window.localStorage.getItem(key);
    if (key !== null && value !== null) entries.push([key, value]);
  }
  return entries;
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

/** A client with the one analytics purpose, as a site passes it to mountOpenCookie. */
function client(window: Window) {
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
  return createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-1`,
    now: () => 1_700_000_000_000,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: "policy-1",
    }),
    reconcile: () => Promise.resolve(),
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: createLocalStorageDecisionStore({
      key: "site.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: (window as unknown as { localStorage: Storage }).localStorage,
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

it("a refusal stored in a __Host- cookie survives two full navigations", async () => {
  // An analytics script whose data-oc-stores pattern also matches the
  // decision cookie.
  const declared = [
    '<script type="text/plain" data-src="https://tracker.example.test/t.js"',
    ' data-oc-resource="tracker" data-oc-category="analytics"',
    ' data-oc-stores="cookie:__Host-opencookie*"></script>',
  ].join("");
  // However a page reports the declaration it refuses, by onError or by
  // rejecting ready, the refusal must stay stored.
  const reported: unknown[] = [];
  const onError = (error: unknown) => {
    reported.push(error);
  };

  // Load 1: the visitor rejects all. A full navigation leaves each page
  // without destroying OpenCookie, so the next page starts from the cookies
  // the page held when it was left; the test tears it down after that.
  const first = page(declared);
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
  let kept = firstJar.kept();
  firstStarted.destroy();
  first.window.close();

  // Loads 2 and 3: each starts from the cookies the previous page kept.
  for (const load of ["load 2", "load 3"]) {
    const next = page(declared);
    const jar = installCookieJar(next.window, kept);
    const started = bootstrapOpenCookie({
      document: next.document,
      onError,
      store: decisionCookie(next.document),
    });
    try {
      await Promise.allSettled([started.ready]);
      await settle();

      expect(started.client.getSnapshot(), load).toMatchObject({
        record: { method: "reject-all" },
      });
      expect(next.document.querySelector(".oc-bar"), load).toBeNull();
      kept = jar.kept();
    } finally {
      started.destroy();
      next.window.close();
    }
  }
});

it("mountOpenCookie refuses a purpose store that could match a prefixed decision cookie", async () => {
  const { document, window } = page();
  const changes = changeEvents(document);
  const site = client(window);
  const mounted: MountedOpenCookie[] = [];
  try {
    expect(
      refusalFrom(() => {
        mounted.push(
          mountOpenCookie({
            client: site,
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

it("an element declaration that matches the bootstrap's storageKey never deletes the decision", async () => {
  // An analytics script that declares every key starting with "site.",
  // which the decision's storageKey does too.
  const declared = [
    '<script type="text/plain" data-src="https://tracker.example.test/t.js"',
    ' data-oc-resource="tracker" data-oc-category="analytics"',
    ' data-oc-stores="local:site.*"></script>',
  ].join("");

  // Load 1: the visitor rejects all, and the page ends by destroying
  // OpenCookie, which cleans up what every blocked resource declares.
  const first = page(declared);
  const firstStarted = bootstrapOpenCookie({
    document: first.document,
    storageKey: "site.consent",
  });
  await firstStarted.ready;
  await firstStarted.client.rejectAll();
  await settle();
  first.window.localStorage.setItem("site.analytics-id", "vendor-id");
  firstStarted.destroy();
  await settle();
  // The cleanup still deletes the rest of what the pattern matches.
  expect(first.window.localStorage.getItem("site.analytics-id")).toBeNull();
  const kept = keptStorage(first.window);
  first.window.close();

  // Load 2: a new page with the same localStorage.
  const second = page(declared);
  for (const [key, value] of kept) {
    second.window.localStorage.setItem(key, value);
  }
  const secondStarted = bootstrapOpenCookie({
    document: second.document,
    storageKey: "site.consent",
  });
  try {
    await secondStarted.ready;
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
