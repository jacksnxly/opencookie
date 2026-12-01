import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentRuntimeDecisionResult,
  type DecisionStore,
  type OpenCookie,
  type OpenCookieOptions,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import {
  resolveGpcRestrictions,
  resolveGpcSignal,
} from "@opencookie-dev/core/domain";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  mountOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// A purpose's declared storage stays while a stored decision still grants
// the purpose: a decision the page restores when it loads, even one stuck
// because its write or its signal failed, and a choice once its write was
// read back, even after the client corrects it. The next page load applies
// what is stored. A purpose a privacy signal restricts keeps nothing, and a
// withdrawal or Reject all ends the keep. Each case reads two vendor keys,
// `ad_id` for advertising and `an_id` for analytics, at the moments it names.

const NOW = 1_700_000_000_000;
const DECISION_KEY = "opencookie.consent";
const STORES = { advertising: ["local:ad_*"], analytics: ["local:an_*"] };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const settleAll = async () => {
  for (let turn = 0; turn < 5; turn += 1) await settle();
};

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

type WebStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;

interface VendorKeys {
  readonly ad_id: string | null;
  readonly an_id: string | null;
}

const outcomeOf = (result: ConsentRuntimeDecisionResult) => ({
  codes:
    "diagnostics" in result
      ? (result.diagnostics ?? []).map(({ code }) => code)
      : [],
  outcome: result.outcome,
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * A tab that records each `opencookie:change` with what the vendor keys held
 * while its listeners ran. Two tabs can share one Web Storage.
 */
function page(shared?: Storage) {
  const window = new Window({ url: "https://shop.example.test/" });
  if (shared !== undefined) {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: shared,
    });
  }
  window.document.body.innerHTML = "<main></main>";
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const document = window.document as unknown as Document;
  const localStorage = (window as unknown as { localStorage: Storage })
    .localStorage;
  const keys = (): VendorKeys => ({
    ad_id: localStorage.getItem("ad_id"),
    an_id: localStorage.getItem("an_id"),
  });
  const seen: (VendorKeys & { readonly detail: OpenCookieChangeDetail })[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    seen.push({
      detail: (event as CustomEvent<OpenCookieChangeDetail>).detail,
      ...keys(),
    });
  });
  return { document, keys, localStorage, seen, window };
}

/** The next page load: a new tab holding everything the last one stored. */
function nextLoad(previous: Storage) {
  const next = page();
  for (let index = 0; index < previous.length; index += 1) {
    const key = previous.key(index);
    if (key !== null) {
      next.localStorage.setItem(key, previous.getItem(key) ?? "");
    }
  }
  return next;
}

/** One Web Storage that two tabs of the site share. */
function sharedStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => {
      items.clear();
    },
    getItem: (key: string) => items.get(key) ?? null,
    key: (index: number) => [...items.keys()][index] ?? null,
    removeItem: (key: string) => {
      items.delete(key);
    },
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
  };
}

/** The decision an earlier visit stored through the bootstrap, as stored. */
async function storedDecision(granted: readonly string[]): Promise<string> {
  const earlier = page();
  const started = bootstrapOpenCookie({
    document: earlier.document,
    policyDefinition: TWO_PURPOSES,
  });
  await started.ready;
  const result = await started.client.savePreferences(granted);
  await settleAll();
  const raw = earlier.localStorage.getItem(DECISION_KEY);
  started.destroy();
  earlier.window.close();
  if (result.outcome !== "committed" || raw === null) {
    throw new Error("The earlier visit must store its decision.");
  }
  return raw;
}

/** A client the site creates itself, so the mount hears no correction. */
function ownClient(
  storage: WebStorage,
  ports: Pick<OpenCookieOptions, "broadcast" | "privacyRestrictions"> = {},
): OpenCookie {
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
      key: DECISION_KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage,
    }),
    ...ports,
  });
}

/** The decision an earlier visit stored through a site's own client. */
async function storedOwnDecision(granted: readonly string[]): Promise<string> {
  const earlier = page();
  const client = ownClient(earlier.localStorage);
  await client.initialize();
  const result = await client.savePreferences(granted);
  await settleAll();
  const raw = earlier.localStorage.getItem(DECISION_KEY);
  earlier.window.close();
  if (result.outcome !== "committed" || raw === null) {
    throw new Error("The earlier visit must store its decision.");
  }
  return raw;
}

/** Global Privacy Control, turned on in the browser, restricting purposes. */
function privacySignalRestricting(purposeIds: readonly string[]) {
  const navigationId = "https://shop.example.test/";
  return resolveGpcRestrictions({
    resolution: resolveGpcSignal({
      navigationId,
      observations: [
        {
          navigationId,
          observedAtMs: NOW,
          source: "browser",
          value: "enabled",
        },
      ],
    }),
    whenEnabled: { purposeIds },
  });
}

describe("a purpose's declared storage while a stored decision still grants it", () => {
  it("survives a restore whose write the browser refuses, and the next load confirms the stored grant", async () => {
    const raw = await storedDecision(["analytics"]);
    const tab = page();
    tab.localStorage.setItem(DECISION_KEY, raw);
    tab.localStorage.setItem("an_id", "visitor-1");
    const started = bootstrapOpenCookie({
      document: tab.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      storage: {
        getItem: (key) => tab.localStorage.getItem(key),
        removeItem: (key) => {
          tab.localStorage.removeItem(key);
        },
        setItem: () => {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        },
      },
    });
    await started.ready;

    // The premise: the restore is stuck where its write was refused, so this
    // tab permits nothing, and the stored decision is unchanged.
    expect(started.client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["analytics"],
      phase: "persistence",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(tab.localStorage.getItem(DECISION_KEY)).toBe(raw);
    expect(tab.seen).toEqual([
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: { permitted: [], restored: true, revoked: [] },
      },
    ]);
    await settleAll();
    expect(tab.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    started.destroy();

    const next = nextLoad(tab.localStorage);
    const again = bootstrapOpenCookie({
      document: next.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await again.ready;
    await settleAll();

    expect(next.seen).toEqual([
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: { permitted: ["analytics"], restored: true, revoked: [] },
      },
    ]);
    expect(next.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    again.destroy();
    next.window.close();
    tab.window.close();
  });

  it("survives two tabs restoring at once on one storage, and the tab that confirms announces it permitted", async () => {
    const raw = await storedDecision(["analytics"]);
    const shared = sharedStorage();
    shared.setItem(DECISION_KEY, raw);
    shared.setItem("an_id", "visitor-1");
    const one = page(shared);
    const two = page(shared);
    const heard: {
      readonly an_id: string | null;
      readonly detail: OpenCookieChangeDetail;
      readonly tab: string;
    }[] = [];
    for (const [name, tab] of [
      ["tab 1", one],
      ["tab 2", two],
    ] as const) {
      tab.document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
        heard.push({
          an_id: shared.getItem("an_id"),
          detail: (event as CustomEvent<OpenCookieChangeDetail>).detail,
          tab: name,
        });
      });
    }

    // Both tabs load in the same task.
    const first = bootstrapOpenCookie({
      document: one.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      storage: shared,
    });
    const second = bootstrapOpenCookie({
      document: two.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      storage: shared,
    });
    await Promise.all([first.ready, second.ready]);
    await settleAll();

    // The premise: tab 2's restore lost the race to stage its write, so it
    // is stuck and permits nothing, while tab 1 confirmed the stored grant.
    expect(second.client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["analytics"],
      phase: "persistence",
    });
    expect(second.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(first.client.getSnapshot().pendingGrant).toBeUndefined();
    expect(first.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(heard).toEqual([
      {
        an_id: "visitor-1",
        detail: { permitted: [], restored: true, revoked: [] },
        tab: "tab 2",
      },
      {
        an_id: "visitor-1",
        detail: { permitted: ["analytics"], restored: true, revoked: [] },
        tab: "tab 1",
      },
    ]);
    expect(shared.getItem("an_id")).toBe("visitor-1");
    first.destroy();
    second.destroy();
    one.window.close();
    two.window.close();
  });

  it("survives a restore whose signal fails at load, and the next load confirms the stored grant", async () => {
    const raw = await storedDecision(["analytics"]);
    const tab = page();
    tab.localStorage.setItem(DECISION_KEY, raw);
    tab.localStorage.setItem("an_id", "visitor-1");
    const started = bootstrapOpenCookie({
      broadcast: () =>
        Promise.reject(new Error("Signal endpoint unavailable.")),
      document: tab.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await started.ready;

    // The premise: the client corrected the restore when its signal failed,
    // so it stays pending and this tab permits nothing.
    expect(started.client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["analytics"],
      phase: "broadcast",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(tab.seen).toEqual([
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: { permitted: [], restored: true, revoked: [] },
      },
    ]);
    await settleAll();
    expect(tab.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    started.destroy();

    const next = nextLoad(tab.localStorage);
    const again = bootstrapOpenCookie({
      broadcast: () => Promise.resolve(),
      document: next.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await again.ready;
    await settleAll();

    expect(next.seen).toEqual([
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: { permitted: ["analytics"], restored: true, revoked: [] },
      },
    ]);
    expect(next.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    again.destroy();
    next.window.close();
    tab.window.close();
  });

  it("survives the correction of a choice that a newer one supersedes, and stays once that one commits", async () => {
    const tab = page();
    const base = createLocalStorageDecisionStore({
      key: DECISION_KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: tab.localStorage,
    });
    // Once armed, the next broadcast and the next granular choice's staging
    // write each wait until they are released.
    let broadcastHeld: Promise<void> | undefined;
    let releaseBroadcast = () => {};
    let stagingHeld: Promise<void> | undefined;
    let releaseStaging = () => {};
    let stagingEntered = false;
    const store: DecisionStore = {
      ...base,
      compareAndSet: async (expected, candidate) => {
        const pending = candidate.pendingGrant;
        const held = stagingHeld;
        if (
          held !== undefined &&
          pending?.kind === "decision" &&
          pending.candidate.method === "granular"
        ) {
          stagingHeld = undefined;
          stagingEntered = true;
          await held;
        }
        return base.compareAndSet(expected, candidate);
      },
    };
    const started = bootstrapOpenCookie({
      broadcast: async () => {
        const held = broadcastHeld;
        broadcastHeld = undefined;
        if (held !== undefined) await held;
      },
      document: tab.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      store,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settleAll();
    tab.localStorage.setItem("an_id", "visitor-1");
    const before = tab.seen.length;
    broadcastHeld = new Promise((resolve) => {
      releaseBroadcast = resolve;
    });
    stagingHeld = new Promise((resolve) => {
      releaseStaging = resolve;
    });

    const first = started.client.acceptAll();
    await settleAll();
    // The premise: Accept all was read back and waits in its broadcast.
    const held = started.client.getSnapshot().pendingGrant;
    expect(held).toMatchObject({
      grantedPurposeIds: ["advertising", "analytics"],
      phase: "broadcast",
    });
    const second = started.client.savePreferences(["advertising", "analytics"]);
    await settleAll();
    // The newer choice is being written while Accept all is still pending.
    expect(stagingEntered).toBe(true);
    expect(started.client.getSnapshot().pendingGrant?.transitionId).toBe(
      held?.transitionId,
    );

    releaseBroadcast();
    await settleAll();

    // The superseded choice was corrected: announced revoked, storage kept.
    expect(tab.seen.slice(before)).toEqual([
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
      },
    ]);

    releaseStaging();
    const results = await Promise.all([first, second]);
    await settleAll();

    expect(results.map(outcomeOf)).toEqual([
      {
        codes: ["grant-activation-conflict", "grant-superseded"],
        outcome: "invalidated",
      },
      { codes: [], outcome: "committed" },
    ]);
    expect(tab.seen.slice(before)).toEqual([
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
      },
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: {
          permitted: ["advertising", "analytics"],
          restored: false,
          revoked: [],
        },
      },
    ]);
    expect(tab.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    started.destroy();
    tab.window.close();
  });

  it("survives a choice that keeps it whose signal fails once, and the next load completes that choice", async () => {
    const tab = page();
    let failNext = false;
    const started = bootstrapOpenCookie({
      broadcast: () => {
        if (!failNext) return Promise.resolve();
        failNext = false;
        return Promise.reject(new Error("Signal endpoint unavailable."));
      },
      document: tab.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settleAll();
    tab.localStorage.setItem("an_id", "visitor-1");
    const before = tab.seen.length;
    failNext = true;

    const result = await started.client.acceptAll();
    await settleAll();

    // The premise: Accept all was read back, but its signal failed, so the
    // client corrected it and this tab permits nothing.
    expect(outcomeOf(result)).toEqual({
      codes: ["grant-signal-broadcast-failed"],
      outcome: "pending",
    });
    expect(started.client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["advertising", "analytics"],
      phase: "broadcast",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(tab.seen.slice(before)).toEqual([
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
      },
    ]);
    expect(tab.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    started.destroy();

    const next = nextLoad(tab.localStorage);
    const again = bootstrapOpenCookie({
      broadcast: () => Promise.resolve(),
      document: next.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await again.ready;
    await settleAll();

    expect(again.client.getSnapshot().record?.method).toBe("accept-all");
    expect(next.seen).toEqual([
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: {
          permitted: ["advertising", "analytics"],
          restored: true,
          revoked: [],
        },
      },
    ]);
    expect(next.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    again.destroy();
    next.window.close();
    tab.window.close();
  });

  it("keeps nothing for a purpose a privacy signal restricts while a stuck restore keeps the rest, through a site's own client", async () => {
    const raw = await storedOwnDecision(["advertising", "analytics"]);
    const tab = page();
    tab.localStorage.setItem(DECISION_KEY, raw);
    tab.localStorage.setItem("ad_id", "visitor-1");
    tab.localStorage.setItem("an_id", "visitor-1");
    const client = ownClient(tab.localStorage, {
      broadcast: () =>
        Promise.reject(new Error("Signal endpoint unavailable.")),
      privacyRestrictions: privacySignalRestricting(["advertising"]),
    });
    const mounted = mountOpenCookie({
      client,
      document: tab.document,
      purposeStores: STORES,
    });
    await mounted.ready;

    // The premise: the restore of [advertising, analytics] is stuck where
    // its signal failed, this tab permits nothing, and the signal restricts
    // advertising.
    expect(client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["advertising", "analytics"],
      phase: "broadcast",
    });
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(client.getSnapshot().runtime.restrictedPurposeIds).toEqual([
      "advertising",
    ]);
    expect(tab.seen).toEqual([
      {
        ad_id: null,
        an_id: "visitor-1",
        detail: { permitted: [], restored: true, revoked: [] },
      },
    ]);
    await settleAll();
    expect(tab.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    mounted.destroy();
    tab.window.close();
  });
});

describe("a purpose's declared storage once the visitor ends the stored grant", () => {
  it("is gone before a withdrawal announces it revoked while a choice's broadcast is held, and stays gone", async () => {
    const tab = page();
    let held: Promise<void> | undefined;
    let release = () => {};
    const started = bootstrapOpenCookie({
      broadcast: async () => {
        const wait = held;
        held = undefined;
        if (wait !== undefined) await wait;
      },
      document: tab.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settleAll();
    tab.localStorage.setItem("an_id", "visitor-1");
    const before = tab.seen.length;
    held = new Promise((resolve) => {
      release = resolve;
    });

    const choice = started.client.acceptAll();
    await settleAll();
    // The premise: Accept all waits in its broadcast, and keeps analytics'
    // storage meanwhile.
    expect(started.client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["advertising", "analytics"],
      phase: "broadcast",
    });
    expect(tab.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });

    const withdrawal = await started.client.withdrawConsent();

    // Stored while the broadcast is still held.
    expect(withdrawal.outcome).toBe("committed");
    expect(started.client.getSnapshot().record?.method).toBe("withdrawal");
    expect(tab.seen.slice(before)).toEqual([
      {
        ad_id: null,
        an_id: null,
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
      },
    ]);
    expect(tab.keys()).toEqual({ ad_id: null, an_id: null });

    release();
    await choice;
    await settleAll();

    expect(tab.seen.slice(before)).toEqual([
      {
        ad_id: null,
        an_id: null,
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
      },
    ]);
    expect(tab.keys()).toEqual({ ad_id: null, an_id: null });
    started.destroy();
    tab.window.close();
  });

  it("is gone for every purpose once Reject all is stored while a restore is stuck at load", async () => {
    const raw = await storedDecision(["advertising", "analytics"]);
    const tab = page();
    tab.localStorage.setItem(DECISION_KEY, raw);
    tab.localStorage.setItem("ad_id", "visitor-1");
    tab.localStorage.setItem("an_id", "visitor-1");
    let loading = true;
    const started = bootstrapOpenCookie({
      broadcast: () =>
        loading
          ? Promise.reject(new Error("Signal endpoint unavailable."))
          : Promise.resolve(),
      document: tab.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
    });
    await started.ready;
    loading = false;
    // The premise: the restore is stuck where its signal failed at load.
    expect(started.client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["advertising", "analytics"],
      phase: "broadcast",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    // Whatever the vendors' keys hold now, none is left once Reject all is
    // stored.
    tab.localStorage.setItem("ad_id", "visitor-1");
    tab.localStorage.setItem("an_id", "visitor-1");

    const result = await started.client.rejectAll();

    expect(outcomeOf(result)).toEqual({ codes: [], outcome: "committed" });
    expect(started.client.getSnapshot().record?.method).toBe("reject-all");
    expect(tab.keys()).toEqual({ ad_id: null, an_id: null });
    await settleAll();
    expect(tab.keys()).toEqual({ ad_id: null, an_id: null });
    started.destroy();
    tab.window.close();
  });
});
