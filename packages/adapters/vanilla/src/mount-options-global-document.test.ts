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
import { afterEach, expect, it, vi } from "vitest";

import { mountOpenCookie } from "./index.js";

// A page that passes no document, as the docs' `mountOpenCookie({ client })`
// does, mounts on its own global document: mountOpenCookie resolves it and
// hands it to the host with the chosen copy.

afterEach(() => {
  vi.unstubAllGlobals();
});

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

it("mounts on the page's own document when no document is given", async () => {
  const window = new Window({ url: "https://www.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  vi.stubGlobal("document", window.document);

  const mounted = mountOpenCookie({ client: createClient() });
  try {
    await mounted.ready;

    expect(
      window.document.querySelector('[data-oc-action="reject-all"]'),
    ).not.toBeNull();
  } finally {
    mounted.destroy();
    window.close();
  }
});
