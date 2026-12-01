import { IncomingMessage as NodeIncomingMessage } from "node:http";
import { Socket } from "node:net";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import {
  createCookieDecisionStore,
  type CookieJarLike,
} from "@opencookie-dev/core/infrastructure";
import { Window } from "happy-dom";

// docs:consumer-path: src/server-consent.ts
// docs:display:start
import type { IncomingMessage } from "node:http";

import {
  createConsentCookieReader,
  type ConsentCookieReadResult,
  type InstalledOpenCookiePolicy,
} from "@opencookie-dev/core/server";

// Pass the file `opencookie policy install --out` wrote, the same one the
// browser bootstraps from.
export function createRequestConsent(
  installedPolicy: InstalledOpenCookiePolicy,
) {
  // Create the reader once, at startup: a policy file that does not derive
  // its recorded digests throws here, not on a request.
  const reader = createConsentCookieReader({
    // The purposes an exact `Sec-GPC: 1` restricts, as in the browser.
    globalPrivacyControl: { purposeIds: ["advertising"] },
    installedPolicy,
    // The name the browser's cookie store writes, with `secure: true`: the
    // `__Host-` prefix keeps other hosts from setting it.
    key: "__Host-opencookie-consent",
  });

  return {
    // A Fetch API Request, as route handlers and edge runtimes receive it.
    fromFetch(request: Request): ConsentCookieReadResult {
      return reader.read(request.headers.get("cookie"), {
        now: Date.now(),
        secGpc: request.headers.get("sec-gpc"),
      });
    },
    // A request on a node:http server.
    fromNode(request: IncomingMessage): ConsentCookieReadResult {
      const secGpc = request.headers["sec-gpc"];
      return reader.read(request.headers.cookie, {
        now: Date.now(),
        secGpc: typeof secGpc === "string" ? secGpc : undefined,
      });
    },
  };
}

// Decide from the permitted purposes, never from the status alone.
export function mayMeasure(consent: ConsentCookieReadResult): boolean {
  return consent.permittedPurposeIds.includes("analytics");
}

// The tag in its blocked form: inert until the browser starts it.
const ANALYTICS_TAG = `<script
  type="text/plain"
  data-src="/metrics.js"
  data-oc-resource="aggregate-metrics"
  data-oc-category="analytics"
></script>`;

// Render the tag only while analytics is permitted, and blocked, so the
// browser starts it once it has confirmed analytics, and blocks it again
// when the visitor turns analytics off.
export function analyticsTag(consent: ConsentCookieReadResult): string {
  return mayMeasure(consent) ? ANALYTICS_TAG : "";
}
// docs:display:end

const purpose = (id: string, disclosure: string, operationId: string) => ({
  dataCategoryIds: ["usage-event"] as const,
  disclosure,
  id,
  label: id === "analytics" ? "Analytics" : "Advertising",
  operationIds: [operationId] as const,
  providerIds: ["site-operator"] as const,
  recipientIds: ["site-operator"] as const,
  retentionIds: ["up-to-180-days"] as const,
});

const policyDefinition: PolicyDefinition = {
  categories: [{ id: "optional", purposeIds: ["advertising", "analytics"] }],
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "campaign-attribution" }, { id: "usage-measurement" }],
  presentationRootCategoryIds: ["optional"],
  providers: [{ id: "site-operator" }],
  purposes: [
    purpose(
      "advertising",
      "Attribute visits to campaigns.",
      "campaign-attribution",
    ),
    purpose(
      "analytics",
      "Measure aggregate product usage.",
      "usage-measurement",
    ),
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "up-to-180-days" }],
};

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

// The tag a server renders for a permitting read, as one element of a page.
function renderedTag(consent: ConsentCookieReadResult) {
  const page = new Window();
  page.document.body.innerHTML = analyticsTag(consent);
  const elements = [...page.document.body.children];
  const script = page.document.querySelector("script");
  const tag = {
    blocked:
      elements.length === 1 &&
      script !== null &&
      script.getAttribute("type") === "text/plain" &&
      !script.hasAttribute("src") &&
      Boolean(script.dataset["src"]) &&
      Boolean(script.dataset["ocResource"]) &&
      script.dataset["ocCategory"] === "analytics",
  };
  page.close();
  return tag;
}

export async function run(): Promise<void> {
  const defined = definePolicy(policyDefinition);
  if (!defined.ok) throw new Error("The sample policy is invalid.");
  const policySnapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-2026-12",
    policy: defined.policy,
    policyVersion: "privacy-2026-12",
  });
  // The JSON file `opencookie policy install --out` writes, as a server
  // imports it: the recorded identity, the definition and generator fields.
  const installedPolicyFile: InstalledOpenCookiePolicy = JSON.parse(
    JSON.stringify({
      catalogueDigest: policySnapshot.catalogueDigest,
      catalogueRevision: policySnapshot.catalogueRevision,
      decisionSurfaceDigest: policySnapshot.decisionSurfaceDigest,
      generatedBy: "opencookie policy install",
      policy: policyDefinition,
      policyVersion: policySnapshot.policyVersion,
      publicationId: "2026-12-release",
    }),
  );

  // A browser's cookie jar for shop.example.com, written by OpenCookie's own
  // cookie store, so the server reads exactly what a browser would send.
  const cookies = new Map([["theme", "dark"]]);
  const jar: CookieJarLike = {
    read: () =>
      [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
    write: (serializedCookie) => {
      const [pair = "", ...attributes] = serializedCookie.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator).trim();
      if (attributes.some((part) => /^\s*max-age=0\s*$/iu.test(part))) {
        cookies.delete(name);
      } else {
        cookies.set(name, pair.slice(separator + 1).trim());
      }
    },
  };
  const resources = defineResourcePolicy({
    policy: policySnapshot.policy,
    resources: [],
    services: [],
  });
  if (!resources.ok) throw new Error("The sample resources are invalid.");
  let sequence = 0;
  const browser = createOpenCookie({
    consentDurationMs: 180 * 24 * 60 * 60 * 1_000,
    idGenerator: (kind) => `${kind}-${String(++sequence)}`,
    now: () => Date.now(),
    policyHistory: [policySnapshot],
    policySnapshot,
    resourcePolicy: resources.resourcePolicy,
    store: createCookieDecisionStore({
      hostname: "shop.example.com",
      jar,
      key: "__Host-opencookie-consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      secure: true,
    }),
  });

  const consent = createRequestConsent(installedPolicyFile);
  const fetchRequest = (headers: Record<string, string>) =>
    new Request("https://shop.example.com/", {
      headers: { cookie: jar.read(), ...headers },
    });

  await browser.initialize();
  const firstVisit = consent.fromFetch(fetchRequest({}));
  check(
    firstVisit.status === "first-visit" && !mayMeasure(firstVisit),
    "A request without a decision must permit nothing.",
  );
  check(
    analyticsTag(firstVisit) === "",
    "A request without a decision must render no tag.",
  );

  await browser.acceptAll();
  const accepted = consent.fromFetch(fetchRequest({}));
  check(
    accepted.status === "active" &&
      accepted.permittedPurposeIds.join() === "advertising,analytics",
    "Accept all must permit every purpose on the server.",
  );
  check(
    renderedTag(accepted).blocked,
    'A permitted tag must render blocked: type="text/plain", data-src, data-oc-resource, data-oc-category="analytics", and no src.',
  );
  const withGpc = consent.fromFetch(fetchRequest({ "sec-gpc": "1" }));
  check(
    withGpc.permittedPurposeIds.join() === "analytics" && mayMeasure(withGpc),
    "An exact Sec-GPC: 1 must restrict only the configured purpose.",
  );

  const socket = new Socket();
  try {
    const nodeRequest = new NodeIncomingMessage(socket);
    nodeRequest.headers = { cookie: jar.read(), "sec-gpc": "1" };
    check(
      consent.fromNode(nodeRequest).permittedPurposeIds.join() === "analytics",
      "The node:http path must read the same decision.",
    );
  } finally {
    socket.destroy();
  }

  await browser.withdrawConsent();
  const withdrawn = consent.fromFetch(fetchRequest({}));
  check(
    withdrawn.status === "withdrawn" &&
      withdrawn.permittedPurposeIds.length === 0,
    "A withdrawn decision must permit nothing.",
  );
  check(
    analyticsTag(withdrawn) === "",
    "A withdrawn decision must render no tag.",
  );
}
