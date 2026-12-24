import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentRuntimeDecisionResult,
  type OpenCookie,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  mountOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// While a changed choice is pending, a purpose that nothing permits any more
// loses what its vendor wrote before `opencookie:change` reports it revoked:
// the choice drops a purpose this one requires, or the browser lost the
// write, which a mount whose client the site created notices without hearing
// a correction. A purpose the stored choice keeps loses nothing: not on such
// a mount, which announces the kept purpose revoked while the choice is
// stored, and not when the client corrects the choice because confirming it
// failed, which announces the purpose revoked while the stored choice still
// grants it and the next page load resumes it.

const NOW = 1_700_000_000_000;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const purpose = (id: string) => ({
  dataCategoryIds: ["usage-event"],
  disclosure: `Uses ${id}.`,
  id,
  operationIds: ["measure"],
  providerIds: ["site-operator"],
  recipientIds: ["site-operator"],
  retentionIds: ["thirteen-months"],
});

const TWO_PURPOSES: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    purpose("advertising"),
    purpose("analytics"),
  ] as unknown as PolicyDefinition["purposes"],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

// Advertising requires analytics.
const DEPENDENT: PolicyDefinition = {
  ...TWO_PURPOSES,
  purposes: [
    { ...purpose("advertising"), dependsOn: ["analytics"] },
    purpose("analytics"),
  ] as unknown as PolicyDefinition["purposes"],
};

const ANALYTICS_KEY = "an_id";
const ADVERTISING_KEY = "ad_id";

type WebStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;

const outcomeOf = (result: ConsentRuntimeDecisionResult) => ({
  codes:
    "diagnostics" in result
      ? (result.diagnostics ?? []).map(({ code }) => code)
      : [],
  outcome: result.outcome,
});

// Once armed, the first write stages the choice and the second activates it;
// that one and every later write throw.
function failingActivation(storage: WebStorage) {
  let armedWrites: number | undefined;
  return {
    arm: () => {
      armedWrites = 0;
    },
    storage: {
      getItem: (key: string) => storage.getItem(key),
      removeItem: (key: string) => {
        storage.removeItem(key);
      },
      setItem: (key: string, value: string) => {
        if (armedWrites !== undefined) {
          armedWrites += 1;
          if (armedWrites >= 2) throw new Error("Storage write unavailable.");
        }
        storage.setItem(key, value);
      },
    },
  };
}

// A page that records each `opencookie:change` with whether the client's
// choice was still pending and what one vendor key held while its listeners
// ran.
function page() {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  const document = window.document as unknown as Document;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const localStorage = (window as unknown as { localStorage: Storage })
    .localStorage;
  const seen: {
    readonly detail: OpenCookieChangeDetail;
    readonly pending: boolean;
    readonly vendorKey: string | null;
  }[] = [];
  const listen = (client: OpenCookie, vendorKey: string) => {
    document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
      seen.push({
        detail: (event as CustomEvent<OpenCookieChangeDetail>).detail,
        pending: client.getSnapshot().grantActivation === "pending",
        vendorKey: localStorage.getItem(vendorKey),
      });
    });
  };
  return { document, listen, localStorage, seen, window };
}

// A client the site creates itself. The mount hears none of its reconcile
// effects, so it never learns of a correction.
function ownClient(storage: WebStorage): OpenCookie {
  const policy = definePolicy(TWO_PURPOSES);
  if (!policy.ok) throw new Error("The test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: [],
    services: [],
  });
  if (!resourcePolicy.ok) throw new Error("The resources must be valid.");
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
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
      storage,
    }),
  });
}

describe("a purpose that nothing permits while a changed choice is pending", () => {
  it("loses its storage before a choice that drops a purpose it requires announces it revoked", async () => {
    const { document, listen, localStorage, seen, window } = page();
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: DEPENDENT,
      purposeStores: { advertising: ["local:ad_*"] },
    });
    await started.ready;
    await started.client.savePreferences(["advertising", "analytics"]);
    await settle();
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "advertising",
      "analytics",
    ]);
    localStorage.setItem(ADVERTISING_KEY, "visitor-1");
    listen(started.client, ADVERTISING_KEY);

    await started.client.savePreferences(["advertising"]);
    await settle();

    expect(seen).toEqual([
      {
        detail: {
          permitted: [],
          restored: false,
          revoked: ["advertising", "analytics"],
        },
        pending: true,
        vendorKey: null,
      },
    ]);
    started.destroy();
    window.close();
  });

  it("loses its storage before the revocation through a site's own client when the browser loses the write", async () => {
    const { document, listen, localStorage, seen, window } = page();
    let ignoreWrites = false;
    const client = ownClient({
      getItem: (key: string) => localStorage.getItem(key),
      removeItem: (key: string) => {
        localStorage.removeItem(key);
      },
      setItem: (key: string, value: string) => {
        if (!ignoreWrites) localStorage.setItem(key, value);
      },
    });
    const mounted = mountOpenCookie({
      client,
      document,
      purposeStores: { analytics: ["local:an_*"] },
    });
    await mounted.ready;
    await client.savePreferences(["analytics"]);
    await settle();
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    localStorage.setItem(ANALYTICS_KEY, "visitor-1");
    listen(client, ANALYTICS_KEY);

    ignoreWrites = true;
    await client.acceptAll().catch(() => undefined);
    await settle();

    expect(seen).toEqual([
      {
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
        pending: true,
        vendorKey: null,
      },
    ]);
    // The grant stays pending where its write was lost, and this mount hears
    // no correction.
    expect(client.getSnapshot().pendingGrant?.phase).toBe("persistence");
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(localStorage.getItem(ANALYTICS_KEY)).toBeNull();
    mounted.destroy();
    window.close();
  });
});

describe("a purpose that a pending choice keeps", () => {
  it("keeps its storage on a mount whose client the site created", async () => {
    const { document, listen, localStorage, seen, window } = page();
    const client = ownClient(localStorage);
    const mounted = mountOpenCookie({
      client,
      document,
      purposeStores: { analytics: ["local:an_*"] },
    });
    await mounted.ready;
    await client.savePreferences(["analytics"]);
    await settle();
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    localStorage.setItem(ANALYTICS_KEY, "visitor-1");
    listen(client, ANALYTICS_KEY);

    await client.savePreferences(["analytics", "advertising"]);
    await settle();

    // The premise: with no reconcile feed, the mount announces analytics
    // revoked while the choice is stored, though the choice keeps it.
    expect(seen.map(({ detail }) => detail)).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
      { permitted: ["advertising", "analytics"], restored: false, revoked: [] },
    ]);
    expect(seen.map(({ vendorKey }) => vendorKey)).toEqual([
      "visitor-1",
      "visitor-1",
    ]);
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "advertising",
      "analytics",
    ]);
    expect(localStorage.getItem(ANALYTICS_KEY)).toBe("visitor-1");
    mounted.destroy();
    window.close();
  });

  it("keeps its storage when the correction announces it revoked, and the next load resumes the stored choice", async () => {
    const { document, listen, localStorage, seen, window } = page();
    const writes = failingActivation(localStorage);
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: { analytics: ["local:an_*"] },
      storage: writes.storage,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settle();
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    localStorage.setItem(ANALYTICS_KEY, "visitor-1");
    writes.arm();
    listen(started.client, ANALYTICS_KEY);

    const result = await started.client.acceptAll();
    await settle();

    expect(seen).toEqual([
      {
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
        pending: true,
        vendorKey: "visitor-1",
      },
    ]);
    expect(outcomeOf(result)).toEqual({
      codes: ["grant-activation-unconfirmed"],
      outcome: "pending",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    started.destroy();

    // The next page load, with storage that works, resumes the stored choice.
    const next = page();
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key !== null) {
        next.localStorage.setItem(key, localStorage.getItem(key) ?? "");
      }
    }
    const again = bootstrapOpenCookie({
      document: next.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: { analytics: ["local:an_*"] },
    });
    next.listen(again.client, ANALYTICS_KEY);
    await again.ready;
    await settle();

    expect(next.seen).toEqual([
      {
        detail: {
          permitted: ["advertising", "analytics"],
          restored: true,
          revoked: [],
        },
        pending: false,
        vendorKey: "visitor-1",
      },
    ]);
    expect(next.localStorage.getItem(ANALYTICS_KEY)).toBe("visitor-1");
    again.destroy();
    next.window.close();
    window.close();
  });
});
