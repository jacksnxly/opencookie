import {
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createOpenCookieBrowserBinding } from "./index.js";

// A page that cannot read its stored decision permits nothing, so a purpose's
// declared stores are deleted, as the docs say. The binding's keep-everything
// window ends when the client's first read settles, whichever way.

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

const offline = (): Promise<never> =>
  Promise.reject(new Error("The decision store is offline."));
const OFFLINE_STORE = {
  clear: offline,
  clearIfCurrent: offline,
  compareAndSet: offline,
  read: offline,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a binding whose client cannot read its stored decision", () => {
  it("deletes what a purpose declares, as a page that permits nothing", async () => {
    const window = new Window({ url: "https://app.example.test/" });
    window.document.body.innerHTML = "<main></main>";
    window.localStorage.setItem("an_1", "vendor-id");
    vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
    const document = window.document as unknown as Document;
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
    const binding = createOpenCookieBrowserBinding({
      createClient: (ports) =>
        createOpenCookie({
          consentDurationMs: 86_400_000,
          idGenerator: ports.idGenerator,
          now: ports.now,
          policySnapshot: snapshot,
          reconcile: ports.reconcile,
          resourcePolicy: resourcePolicy.resourcePolicy,
          store: OFFLINE_STORE,
        }),
    });

    const mounted = binding.mount({
      document,
      onError: () => undefined,
      purposeStores: { analytics: ["local:an_*"] },
    });
    await expect(mounted.ready).rejects.toThrow();
    await settle();
    await settle();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    mounted.destroy();
    window.close();
  });
});
