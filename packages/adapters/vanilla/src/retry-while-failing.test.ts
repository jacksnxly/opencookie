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
import { expect, it } from "vitest";

import { createOpenCookieBrowserBinding, VANILLA_COPY_EN } from "./index.js";

const KEY = "opencookie.consent";
const RETRY = '[data-oc-action="retry-pending-grant"]';
const ACTIVE_SCRIPT = '[data-oc-active-resource="analytics-script"]';
const unsaved = {
  diagnostics: [{ code: "grant-write-failed" }],
  outcome: "pending",
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("tries once more and saves when the visitor presses Retry while the previous Retry's write is failing", async () => {
  const catalogue = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "measure" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Measures visits.",
        id: "analytics",
        operationIds: ["measure"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["session"],
      },
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const resources = defineResourcePolicy({
    policy: catalogue.policy,
    resources: [
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "metrics",
      },
    ],
    services: [{ id: "metrics" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");

  const writing = deferred();
  const finishWrite = deferred();
  let writes = 0;
  const retryResults: ReturnType<OpenCookie["retryPendingGrant"]>[] = [];
  const binding = createOpenCookieBrowserBinding({
    createClient: (ports) => {
      const store = createLocalStorageDecisionStore({
        key: KEY,
        schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
        storage: ports.storage,
      });
      const runtime = createOpenCookie({
        consentDurationMs: 86_400_000,
        idGenerator: ports.idGenerator,
        now: ports.now,
        policySnapshot: createPolicySnapshot({
          catalogueRevision: "catalogue-1",
          policy: catalogue.policy,
          policyVersion: "policy-1",
        }),
        reconcile: ports.reconcile,
        resourcePolicy: resources.resourcePolicy,
        store: {
          ...store,
          compareAndSet: async (expected, candidate) => {
            const call = ++writes;
            if (call === 2) {
              writing.resolve();
              await finishWrite.promise;
            }
            if (call <= 2) throw new Error("The store is down.");
            return store.compareAndSet(expected, candidate);
          },
        },
      });
      return {
        ...runtime,
        retryPendingGrant: () => {
          const result = runtime.retryPendingGrant();
          retryResults.push(result);
          return result;
        },
      };
    },
  });
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  const script = document.createElement("script");
  script.type = "text/plain";
  script.dataset["ocCategory"] = "analytics";
  script.dataset["ocResource"] = "analytics-script";
  script.dataset["src"] = "https://tracker.example.test/analytics.js";
  document.head.append(script);
  const mounted = binding.mount({ copy: VANILLA_COPY_EN, document });
  const pressRetry = () => {
    const button = document.querySelector<HTMLButtonElement>(RETRY);
    if (!button || button.disabled)
      throw new Error("Expected an enabled Retry button.");
    const calls = retryResults.length;
    button.click();
    const result = retryResults[calls];
    if (!result) throw new Error("The Retry button must call the client.");
    return result;
  };

  try {
    await mounted.ready;
    await expect(binding.client.acceptAll()).resolves.toMatchObject(unsaved);
    const first = pressRetry();
    await writing.promise;

    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      VANILLA_COPY_EN.persistenceFailure,
    );
    expect(binding.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(document.querySelector(ACTIVE_SCRIPT)).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBeNull();

    const second = pressRetry();
    expect(writes).toBe(2);
    finishWrite.resolve();
    await expect(first).resolves.toMatchObject(unsaved);
    await expect(second).resolves.toMatchObject({ outcome: "committed" });
    expect(writes).toBe(4);
    expect(window.localStorage.getItem(KEY)).toContain('"method":"accept-all"');
    expect(binding.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(document.querySelector(ACTIVE_SCRIPT)).not.toBeNull();
    expect(document.querySelector(RETRY)).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
  } finally {
    finishWrite.resolve();
    mounted.destroy();
    window.close();
  }
});
