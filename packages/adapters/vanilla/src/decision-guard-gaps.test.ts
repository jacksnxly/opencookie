import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { createCookieDecisionStore } from "@opencookie-dev/core/infrastructure";
import { createConsentCookieReader } from "@opencookie-dev/core/server";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { storedDecisionReader } from "./auto-bootstrap.js";
import { createOpenCookieBrowserBinding } from "./index.js";
import {
  deleteStores,
  parseDeclaredStores,
  parsePurposeStores,
} from "./storage-cleanup.js";

// Three gaps in what the decision-key guard keeps: a cleanup before the
// client has read its decision, a prefix spelled in another case, and a cookie
// name padded with whitespace other than SP and HTAB.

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

const BLOCKED_SCRIPT =
  '<script type="text/plain" data-oc-resource="analytics-script" data-oc-category="analytics" data-src="/a.js" data-oc-stores="local:site.*"></script>';

function page() {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = `<main></main>${BLOCKED_SCRIPT}`;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document: window.document as unknown as Document, window };
}

function snapshotOf() {
  const policy = definePolicy(POLICY);
  if (!policy.ok) throw new Error("Test policy must be valid.");
  return {
    policy,
    snapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: "policy-1",
    }),
  };
}

/** A binding whose client keeps its decision in Web Storage or in a cookie. */
function binding(store: "cookie" | "local") {
  const { policy, snapshot } = snapshotOf();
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
        store:
          store === "local"
            ? createLocalStorageDecisionStore({
                key: "site.consent",
                schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
                storage: ports.storage,
              })
            : createCookieDecisionStore({
                hostname: "app.example.test",
                jar: {
                  read: () => globalThis.document.cookie,
                  write: (serialized) => {
                    globalThis.document.cookie = serialized;
                  },
                },
                key: "site_consent",
                schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
              }),
      }),
  });
}

/** An earlier page load whose visitor rejected: the refusal is stored. */
async function storeRefusal(document: Document, window: Window) {
  const first = binding("local");
  const mounted = first.mount({ document });
  await mounted.ready;
  await first.client.rejectAll();
  await settle();
  const stored = window.localStorage.getItem("site.consent");
  expect(stored).toContain('"reject-all"');
  mounted.destroy();
  await settle();
  expect(window.localStorage.getItem("site.consent")).toBe(stored);
  return stored;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a binding destroyed before its client has read the stored decision", () => {
  it("leaves the key the client keeps its decision under", async () => {
    const { document, window } = page();
    const stored = await storeRefusal(document, window);

    const next = binding("local").mount({ document });
    next.destroy();
    await settle();
    await settle();

    expect(window.localStorage.getItem("site.consent")).toBe(stored);
    window.close();
  });

  it("keeps the refusal through a mount, a destroy and a second mount", async () => {
    const { document, window } = page();
    const stored = await storeRefusal(document, window);

    const site = binding("local");
    site.mount({ document }).destroy();
    const second = site.mount({ document });
    await second.ready;
    await settle();

    expect(site.client.getSnapshot().record?.method).toBe("reject-all");
    expect(window.localStorage.getItem("site.consent")).toBe(stored);
    second.destroy();
    window.close();
  });

  it("deletes what the pattern matches after the first read, and keeps the decision", async () => {
    const { document, window } = page();
    const stored = await storeRefusal(document, window);

    const mounted = binding("local").mount({ document });
    await mounted.ready;
    window.localStorage.setItem("site.analytics", "vendor-id");
    mounted.destroy();
    await settle();

    expect(window.localStorage.getItem("site.analytics")).toBeNull();
    expect(window.localStorage.getItem("site.consent")).toBe(stored);
    window.close();
  });

  it("ends the keep-everything window for a client whose decision store is a cookie", async () => {
    const { document, window } = page();
    vi.stubGlobal("document", document);
    const mounted = binding("cookie").mount({ document });
    await mounted.ready;
    window.localStorage.setItem("site.analytics", "vendor-id");

    mounted.destroy();
    await settle();

    expect(window.localStorage.getItem("site.analytics")).toBeNull();
    window.close();
  });
});

// A stub https document whose cookie jar keeps its raw header, so a name
// spelled in another case or padded with whitespace stays as written.
function cookieDocument(header: string): {
  document: Document;
  raw: () => string;
} {
  let raw = header;
  const document = {
    get cookie(): string {
      return raw;
    },
    set cookie(written: string) {
      const [pair = ""] = written.split(";");
      const name = pair.split("=")[0] ?? "";
      if (/;\s*Max-Age=0/iu.test(written)) {
        raw = raw
          .split(";")
          .filter(
            (cookie) => cookie.replace(/^[ \t]+/u, "").split("=")[0] !== name,
          )
          .join(";");
      }
    },
    defaultView: undefined,
    location: {
      hostname: "app.example.test",
      pathname: "/",
      protocol: "https:",
    },
  };
  return { document: document as unknown as Document, raw: () => raw };
}

const PREFIXED = [
  "__HOST-opencookie-consent",
  "__secure-opencookie-consent",
] as const;
const CANONICAL = [
  "__Host-opencookie-consent",
  "__Secure-opencookie-consent",
] as const;

describe("the decision cookie spelled with another case of its prefix", () => {
  it.each(["cookie:_*", "cookie:__*"])(
    "is kept when %s is declared, as the canonical spellings are",
    (declaration) => {
      const names = [...PREFIXED, ...CANONICAL];
      const { document, raw } = cookieDocument(
        [...names, "__utmz"].map((name) => `${name}=1`).join("; "),
      );

      deleteStores(document, parseDeclaredStores(declaration), "analytics");

      const left = raw()
        .split(";")
        .map((cookie) => cookie.trim().split("=")[0]);
      expect(left).toEqual(expect.arrayContaining([...names]));
      expect(left).not.toContain("__utmz");
    },
  );

  it.each(PREFIXED)("is refused when %s is declared verbatim", (name) => {
    expect(() => parseDeclaredStores(`cookie:${name}`)).toThrow(
      /could match OpenCookie's own stored decision/u,
    );
    expect(() =>
      parsePurposeStores({ analytics: [`cookie:${name}`] }, ["analytics"]),
    ).toThrow(/could match OpenCookie's own stored decision/u);
  });
});

const NOW = 1_800_000_000_000;
const NBSP = " ";
const NAME = "opencookie-consent";

function value(method: "accept-all" | "reject-all"): string {
  const decision = method === "accept-all" ? "granted" : "denied";
  const { snapshot } = snapshotOf();
  return encodeURIComponent(
    JSON.stringify({
      record: {
        catalogueDigest: snapshot.catalogueDigest,
        decidedAt: NOW - 1000,
        decisionSurfaceDigest: snapshot.decisionSurfaceDigest,
        decisions: { analytics: decision },
        expiresAt: NOW + 86_400_000,
        method,
        policyVersion: "policy-1",
        recordId: "record-1",
        revision: 1,
      },
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    }),
  );
}

describe("a cookie name padded with whitespace other than SP and HTAB", () => {
  it("is another cookie to the drop-in's cross-tab reader and to core's reader", async () => {
    const header = `${NBSP}${NAME}=${value("accept-all")}; \t ${NAME}=${value("reject-all")} \t`;
    const read = storedDecisionReader({
      hostname: "app.example.test",
      key: NAME,
      kind: "cookie",
      read: () => header,
      secure: false,
      write: () => undefined,
    });

    expect(await read()).toBe(`${NAME}=${value("reject-all")}`);

    const { snapshot } = snapshotOf();
    const reader = createConsentCookieReader({
      installedPolicy: {
        catalogueDigest: snapshot.catalogueDigest,
        catalogueRevision: "catalogue-1",
        decisionSurfaceDigest: snapshot.decisionSurfaceDigest,
        policy: POLICY,
        policyVersion: "policy-1",
      },
      key: NAME,
    });
    expect(reader.read(header, { now: NOW })).toMatchObject({
      method: "reject-all",
      status: "active",
    });
  });

  it("is its own name to the cleanup, which still trims SP and HTAB", () => {
    const padded = cookieDocument(`${NBSP}_ga=1`);
    expect(() => {
      deleteStores(
        padded.document,
        parseDeclaredStores("cookie:_*"),
        "analytics",
      );
    }).not.toThrow();
    expect(padded.raw()).toBe(`${NBSP}_ga=1`);

    const tabbed = cookieDocument("\t_ga=1; other=2");
    deleteStores(
      tabbed.document,
      parseDeclaredStores("cookie:_*"),
      "analytics",
    );
    expect(tabbed.raw()).toBe(" other=2");
  });
});
