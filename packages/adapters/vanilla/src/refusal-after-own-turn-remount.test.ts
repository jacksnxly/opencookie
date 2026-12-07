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
import { afterEach, describe, expect, it, vi } from "vitest";

import { createOpenCookieBrowserBinding } from "./index.js";

// An earlier page load left an Accept all half-saved: staged in the store and
// never committed, because the page was left first. On the next page, site
// code makes a choice in the same turn the binding is mounted, and the binding
// is destroyed in that turn and mounted again a turn later, as React's
// StrictMode does in development. The visitor's Reject all on the remounted
// page must be saved, and the next page load must keep it instead of
// completing the earlier Accept all.

const KEY = "opencookie.remount.test";
const NOW = 1_700_000_000_000;

const settleDom = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};
// A turn later: settled, and at least one more macrotask.
const aTurnLater = async (): Promise<void> => {
  await settleDom();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function declaration(document: Document): HTMLScriptElement {
  const script = document.createElement("script");
  script.type = "text/plain";
  script.dataset["ocCategory"] = "analytics";
  script.dataset["ocResource"] = "analytics-script";
  script.textContent = "globalThis.__openCookieHalfSavedTest = true";
  return script;
}

function page() {
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  document.body.append(declaration(document));
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document, window };
}

function createBinding(
  options: {
    readonly broadcast?: () => Promise<void>;
    readonly policyVersion?: string;
  } = {},
) {
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Understand aggregate site usage.",
        id: "analytics",
        label: "Analytics",
        operationIds: ["aggregate-measurement"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["session"],
      },
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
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
  let client: OpenCookie | undefined;
  const binding = createOpenCookieBrowserBinding({
    createClient: (ports) => {
      client = createOpenCookie({
        ...(options.broadcast === undefined
          ? {}
          : { broadcast: options.broadcast }),
        consentDurationMs: 86_400_000,
        idGenerator: ports.idGenerator,
        now: ports.now,
        policySnapshot: createPolicySnapshot({
          catalogueRevision: "catalogue-1",
          policy: policy.policy,
          policyVersion: options.policyVersion ?? "policy-1",
        }),
        reconcile: ports.reconcile,
        resourcePolicy: resourcePolicy.resourcePolicy,
        store: createLocalStorageDecisionStore({
          key: KEY,
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: ports.storage,
        }),
      });
      return client;
    },
    now: () => NOW,
  });
  if (client === undefined) throw new Error("Client factory was not invoked.");
  return { binding, client };
}

/**
 * An earlier page load: the visitor accepts, the site's broadcast never
 * settles, and the page is left with the grant staged. Returns what it left
 * in storage.
 */
async function halfSavedAccept(): Promise<string> {
  const earlier = page();
  const fixture = createBinding({
    broadcast: () => new Promise<void>(() => undefined),
  });
  const mounted = fixture.binding.mount({ document: earlier.document });
  await mounted.ready;
  void fixture.client.acceptAll();
  await aTurnLater();
  const stored = earlier.window.localStorage.getItem(KEY);
  if (stored === null || !stored.includes("pendingGrant")) {
    throw new Error("The earlier page load must leave a staged grant.");
  }
  earlier.window.close();
  return stored;
}

/** The next page load, with what the earlier one left in storage. */
function nextLoad(stored: string) {
  const next = page();
  next.window.localStorage.setItem(KEY, stored);
  return next;
}

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * The next page after a half-saved Accept all: site code refuses in the turn
 * the binding is mounted, the binding is destroyed in that turn, mounted again
 * a turn later, and then the visitor refuses with `refuse`. Returns what the
 * refusal reported, what the remounted page and the store hold, and what the
 * page load after it reads and starts.
 */
async function refuseOnRemountedPage(
  refuse: (
    fixture: ReturnType<typeof createBinding>,
    document: Document,
  ) => Promise<string>,
) {
  const second = nextLoad(await halfSavedAccept());
  const fixture = createBinding();
  const early = fixture.binding.mount({ document: second.document });
  const ownTurn = fixture.client.rejectAll().then(
    () => "settled",
    () => "threw",
  );
  early.destroy();
  void early.ready.catch(() => undefined);
  await ownTurn;
  await aTurnLater();
  const again = fixture.binding.mount({ document: second.document });
  await again.ready.catch(() => undefined);
  await settleDom();
  await aTurnLater();

  const refusal = await refuse(fixture, second.document);
  await settleDom();
  await aTurnLater();
  const afterRefusal = fixture.client.getSnapshot();
  const stored = second.window.localStorage.getItem(KEY) ?? "";
  again.destroy();
  second.window.close();

  const third = nextLoad(stored);
  const next = createBinding();
  const mounted = next.binding.mount({ document: third.document });
  await mounted.ready.catch(() => undefined);
  await settleDom();
  await aTurnLater();
  const read = next.client.getSnapshot();
  const started = third.document.querySelectorAll(
    "script[data-oc-active-resource]",
  ).length;
  mounted.destroy();
  third.window.close();

  return {
    next: {
      method: read.record?.method,
      permitted: read.runtime.permittedPurposeIds,
      started,
    },
    refusal,
    remounted: {
      lastPersistenceStatus: afterRefusal.lastPersistenceStatus,
      permitted: afterRefusal.runtime.permittedPurposeIds,
    },
    stored: {
      holdsGrant: stored.includes("pendingGrant"),
      rejectAll: stored.includes("reject-all"),
    },
  };
}

const KEPT = {
  next: { method: "reject-all", permitted: [], started: 0 },
  remounted: { lastPersistenceStatus: "confirmed", permitted: [] },
  stored: { holdsGrant: false, rejectAll: true },
};

describe("a refusal on the page remounted after a choice in the early mount's own turn", () => {
  it("is saved, and the next page load keeps it instead of completing the earlier accept", async () => {
    const observed = await refuseOnRemountedPage((fixture) =>
      fixture.client.rejectAll().then(
        (result) => result.outcome,
        (error: unknown) => `threw: ${String(error)}`,
      ),
    );

    expect(observed).toEqual({ ...KEPT, refusal: "committed" });
  });

  it("is saved when the visitor clicks Reject all in the banner", async () => {
    const observed = await refuseOnRemountedPage(async (_fixture, document) => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-oc-action="reject-all"]',
      );
      if (button === null) return "no Reject all button";
      button.click();
      await settleDom();
      return "clicked";
    });

    expect(observed).toEqual({ ...KEPT, refusal: "clicked" });
  });
});
