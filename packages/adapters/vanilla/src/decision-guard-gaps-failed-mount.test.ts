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

import { createOpenCookieBrowserBinding } from "./index.js";

// A mount that throws leaves the client unread, so the binding's next mount
// must still read the stored decision and apply it.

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

const KNOWN =
  '<script type="text/plain" data-oc-resource="analytics-script" data-oc-category="analytics" data-src="/a.js" data-oc-stores="local:site.*"></script>';
const UNKNOWN =
  '<script id="unknown" type="text/plain" data-oc-resource="unknown-script" data-oc-category="analytics" data-src="/b.js"></script>';

function binding() {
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
  if (!resourcePolicy.ok) throw new Error("Test resource policy invalid.");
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

/** A page whose earlier load stored `choice`, then a binding whose first mount fails. */
async function remountedAfterFailure(choice: "acceptAll" | "rejectAll") {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = `<main></main>${KNOWN}`;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const document = window.document as unknown as Document;

  const first = binding();
  const earlier = first.mount({ document });
  await earlier.ready;
  await first.client[choice]();
  await settle();
  earlier.destroy();
  await settle();
  window.localStorage.setItem("site.analytics", "vendor-id");

  const site = binding();
  document.body.insertAdjacentHTML("beforeend", UNKNOWN);
  expect(() => site.mount({ document, onError: () => undefined })).toThrow();
  document.getElementById("unknown")?.remove();
  await settle();

  const mounted = site.mount({ document });
  await mounted.ready;
  await settle();
  return { document, mounted, site, window };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a binding whose first mount threw", () => {
  it("restores a stored refusal on the next mount, without asking again", async () => {
    const { document, mounted, site, window } =
      await remountedAfterFailure("rejectAll");

    expect(site.client.getSnapshot().record?.method).toBe("reject-all");
    expect(document.querySelector(".oc-bar")).toBeNull();
    mounted.destroy();
    window.close();
  });

  it("applies a stored grant on the next mount and keeps what its vendor wrote", async () => {
    const { mounted, site, window } = await remountedAfterFailure("acceptAll");

    expect(site.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(window.localStorage.getItem("site.analytics")).toBe("vendor-id");
    mounted.destroy();
    window.close();
  });
});
