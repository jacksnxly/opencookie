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
import { describe, expect, it, vi } from "vitest";

import {
  mountOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// A client the site creates itself never tells the mount that storing or
// signalling a choice failed. The mount cannot tell a kept purpose from one
// the tab no longer permits, so it announces what the client permits: each
// permitted purpose revoked while a new choice is stored, and the ones the
// choice grants once it is.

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

describe("a mount with a client the site creates", () => {
  it("announces the runtime's list while a new choice is stored", async () => {
    const window = new Window({ url: "https://shop.example.test/" });
    window.document.body.innerHTML = "<main></main>";
    const document = window.document as unknown as Document;
    vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
    const policy = definePolicy(TWO_PURPOSES);
    if (!policy.ok) throw new Error("The test policy must be valid.");
    const resourcePolicy = defineResourcePolicy({
      policy: policy.policy,
      resources: [],
      services: [],
    });
    if (!resourcePolicy.ok) throw new Error("The resources must be valid.");
    let sequence = 0;
    const client = createOpenCookie({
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
        storage: (window as unknown as { localStorage: Storage }).localStorage,
      }),
    });
    const mounted = mountOpenCookie({ client, document });
    await mounted.ready;
    await client.savePreferences(["analytics"]);
    await settle();
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    const events: OpenCookieChangeDetail[] = [];
    document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
      events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
    });

    await client.acceptAll();
    await settle();

    expect(events).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
      { permitted: ["advertising", "analytics"], restored: false, revoked: [] },
    ]);
    mounted.destroy();
    window.close();
  });
});
