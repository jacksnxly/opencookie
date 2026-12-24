import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";

import { mountOpenCookie } from "./index.js";

// Two tabs that choose in the same instant both store the next revision of the
// same record: one a yes, the other a no. The revision alone does not tell the
// two apart, and the tab with the yes must still stop what it started.

const KEY = "opencookie.consent";
const PURPOSES = ["analytics", "marketing"];

function tab(storage: Map<string, string>, also?: Map<string, string>) {
  const defined = definePolicy({
    dataCategories: [{ id: "usage" }],
    operations: [{ id: "measure" }],
    providers: [{ id: "site" }],
    purposes: PURPOSES.map((id) => ({
      dataCategoryIds: ["usage"],
      disclosure: `Uses ${id}.`,
      id,
      label: id,
      operationIds: ["measure"],
      providerIds: ["site"],
      recipientIds: ["site"],
      retentionIds: ["session"],
    })),
    recipients: [{ id: "site" }],
    retentions: [{ id: "session" }],
  });
  if (!defined.ok) throw new Error("Test policy must be valid.");
  const resources = defineResourcePolicy({
    policy: defined.policy,
    resources: PURPOSES.map((id) => ({
      access: "optional" as const,
      id: `${id}-script`,
      purposeIds: [id],
      serviceId: "service",
    })),
    services: [{ id: "service" }],
  });
  if (!resources.ok) throw new Error("Test resources must be valid.");
  const window = new Window({ url: "https://shop.example.test/" });
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: globalThis.BroadcastChannel,
  });
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  let sequence = 0;
  const client = createOpenCookie({
    broadcast: () => Promise.resolve(),
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => Date.now(),
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: defined.policy,
      policyVersion: "policy-1",
    }),
    reconcile: () => Promise.resolve(),
    resourcePolicy: resources.resourcePolicy,
    store: createLocalStorageDecisionStore({
      key: KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        removeItem: (key) => {
          storage.delete(key);
        },
        setItem: (key, value) => {
          storage.set(key, value);
          also?.set(key, value);
        },
      },
    }),
  });
  const mounted = mountOpenCookie({
    client,
    document: window.document as unknown as Document,
  });
  return {
    client,
    close: () => {
      mounted.destroy();
      window.close();
    },
    ready: mounted.ready,
    reload,
  };
}

it("stops what a yes started when another tab's no crossed it", async () => {
  const storage = new Map<string, string>();
  const first = tab(storage);
  await first.ready;
  await first.client.savePreferences(["analytics"]);
  first.close();

  const yes = tab(storage);
  // This tab still knows only the first choice when it refuses.
  const no = tab(new Map(storage), storage);
  await Promise.all([yes.ready, no.ready]);
  await yes.client.acceptAll();
  expect(yes.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
    PURPOSES,
  );
  expect(yes.reload).not.toHaveBeenCalled();

  await no.client.rejectAll();
  expect(no.client.getSnapshot().record?.revision).toBe(
    yes.client.getSnapshot().record?.revision,
  );
  await vi.waitFor(
    () => {
      expect(yes.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect(yes.reload).toHaveBeenCalled();
    },
    { interval: 50, timeout: 3_000 },
  );
  yes.close();
  no.close();
});
