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

import { mountOpenCookie } from "./index.js";

// A start that fails to read the stored decision settles the page as one that
// permits nothing. It announces nothing at the failure, but it follows the
// paths of a restored page from then on: a stored decision cleans up and is
// announced, and a settings link opens the choices.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const POLICY: PolicyDefinition = {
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

const STORES = { advertising: ["local:ad_*"], analytics: ["local:an_*"] };

interface Detail {
  permitted: string[];
  restored: boolean;
  revoked: string[];
}

/** A page whose client cannot read its stored decision once, then can. */
function failedStart() {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML =
    '<main></main><footer><a href="#privacy" data-oc-open-preferences>Cookie settings</a></footer>';
  const document = window.document as unknown as Document;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const policy = definePolicy(POLICY);
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const inner = createLocalStorageDecisionStore({
    key: "opencookie.consent",
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: window.localStorage,
  });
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
  let reads = 0;
  let ids = 0;
  const client = createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((ids += 1))}`,
    now: () => 1_700_000_000_000,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: "policy-1",
    }),
    reconcile: () => Promise.resolve(),
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: {
      ...inner,
      read: (...args) =>
        (reads += 1) === 1
          ? Promise.reject(new Error("The decision store is offline."))
          : inner.read(...args),
    },
  });
  const changes: Detail[] = [];
  document.addEventListener("opencookie:change", (event) => {
    changes.push((event as CustomEvent<Detail>).detail);
  });
  const mounted = mountOpenCookie({
    client,
    document,
    onError: () => undefined,
    purposeStores: STORES,
  });
  const dialog = () => document.querySelector("dialog");
  return { changes, client, dialog, document, mounted, window };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a page whose start failed to read the stored decision", () => {
  it("deletes at once what a refused purpose's vendor wrote after the failure", async () => {
    const { client, mounted, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    window.localStorage.setItem("an_1", "vendor-id");

    await client.rejectAll();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    mounted.destroy();
    window.close();
  });

  it("announces a grant stored after the failure, as not restored", async () => {
    const { changes, client, mounted, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    await client.savePreferences(["analytics"]);
    await settle();

    expect(changes).toEqual([
      { permitted: ["analytics"], restored: false, revoked: [] },
    ]);
    mounted.destroy();
    window.close();
  });

  it("announces nothing at the failure, nor for a refusal stored after it", async () => {
    const { changes, client, mounted, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    expect(changes).toEqual([]);

    await client.rejectAll();
    await settle();

    expect(changes).toEqual([]);
    mounted.destroy();
    window.close();
  });

  it("opens the choices from a settings link", async () => {
    const { dialog, document, mounted, window } = failedStart();
    await expect(mounted.ready).rejects.toThrow();
    await settle();

    const link = document.querySelector("[data-oc-open-preferences]");
    link?.dispatchEvent(
      new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    );
    await settle();

    expect(dialog()?.open).toBe(true);
    mounted.destroy();
    window.close();
  });
});
