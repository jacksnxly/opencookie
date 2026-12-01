import {
  type ConsentRuntimeDecisionResult,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// Two purposeStores cleanup rules, each pinned by one case: a choice made on
// this page keeps no storage once another tab's write beat its own, and a
// grant the page loaded with keeps its purposes' storage even when
// `initialize()` rejects. Each case reads two vendor keys, `ad_id` for
// advertising and `an_id` for analytics, at the moments it names.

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

describe("a purpose's declared storage when another tab's stored refusal beats this tab's choice", () => {
  // Pins the rule that a choice made on this page keeps nothing in its
  // persistence phase (`keptByStoredGrant` in mount.ts). Its write lost to
  // another tab's, so this tab cannot tell what is stored, and here the store
  // holds that tab's refusal: keeping the storage would keep a vendor ID
  // against it.
  it("is gone before Accept all announces it revoked when its write loses to another tab's Reject all", async () => {
    const raw = await storedDecision(["analytics"]);
    const shared = sharedStorage();
    shared.setItem(DECISION_KEY, raw);
    const one = page(shared);
    const first = bootstrapOpenCookie({
      document: one.document,
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      storage: shared,
    });
    await first.ready;
    await settleAll();
    const two = page(shared);
    // Tab 2 declares no purposeStores, so whatever is deleted, tab 1 deleted.
    const second = bootstrapOpenCookie({
      document: two.document,
      policyDefinition: TWO_PURPOSES,
      storage: shared,
    });
    await second.ready;
    await settleAll();
    // Both tabs permit analytics, whose vendor wrote its ID.
    expect(first.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(second.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    shared.setItem("an_id", "visitor-1");

    const refusal = await second.client.rejectAll();
    await settleAll();

    // The premise: tab 2's Reject all is stored, and tab 1 has not adopted
    // it, so tab 1 still permits analytics and its vendor ID is in place.
    expect(outcomeOf(refusal)).toEqual({ codes: [], outcome: "committed" });
    expect(second.client.getSnapshot().record?.method).toBe("reject-all");
    const refused = shared.getItem(DECISION_KEY);
    expect(first.client.getSnapshot().record?.method).toBe("granular");
    expect(first.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(one.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    const before = one.seen.length;

    const choice = await first.client.acceptAll();
    await settleAll();

    // Tab 1's write lost to the stored refusal, which stays stored.
    expect(outcomeOf(choice)).toEqual({
      codes: ["grant-write-conflict"],
      outcome: "pending",
    });
    expect(first.client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["advertising", "analytics"],
      phase: "persistence",
    });
    expect(shared.getItem(DECISION_KEY)).toBe(refused);
    expect(one.seen.slice(before)).toEqual([
      {
        ad_id: null,
        an_id: null,
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
      },
    ]);
    expect(one.keys()).toEqual({ ad_id: null, an_id: null });
    first.destroy();
    second.destroy();
    one.window.close();
    two.window.close();
  });
});

describe("a purpose's declared storage when starting up fails while the page's restore is stuck", () => {
  // Pins `if (!restored) noteLoadedGrant();` in the client's subscribe
  // callback in mount.ts. A grant pending while the page loads is one it
  // loaded with, so its purposes keep their storage. When `initialize()`
  // rejects, only that callback has seen the grant.
  it("survives a restore whose clock fails once its write is confirmed and whose rollback the storage refuses, and the next load confirms the stored grant", async () => {
    const raw = await storedDecision(["analytics"]);
    const tab = page();
    tab.localStorage.setItem(DECISION_KEY, raw);
    tab.localStorage.setItem("an_id", "visitor-1");
    // The restore writes the decision twice, to stage its grant and to
    // confirm it. From then on the clock fails and the storage refuses every
    // change, so the restore can neither finish nor roll back.
    let decisionWrites = 0;
    const failing = () => decisionWrites >= 2;
    const refusal = () => new Error("The storage refuses every change.");
    const started = bootstrapOpenCookie({
      document: tab.document,
      now: () => {
        if (failing()) throw new Error("The clock is unavailable.");
        return Date.now();
      },
      policyDefinition: TWO_PURPOSES,
      purposeStores: STORES,
      storage: {
        getItem: (key) => tab.localStorage.getItem(key),
        removeItem: (key) => {
          if (failing()) throw refusal();
          tab.localStorage.removeItem(key);
        },
        setItem: (key, value) => {
          if (failing()) throw refusal();
          tab.localStorage.setItem(key, value);
          if (key === DECISION_KEY) decisionWrites += 1;
        },
      },
    });

    await expect(started.ready).rejects.toThrow("The clock is unavailable.");

    // The premise: the restore is stuck in its persistence phase, this tab
    // permits nothing, and the stored decision still grants analytics.
    expect(started.client.getSnapshot().pendingGrant).toMatchObject({
      grantedPurposeIds: ["analytics"],
      phase: "persistence",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(tab.localStorage.getItem(DECISION_KEY)).toBe(raw);
    expect(tab.seen).toEqual([]);
    expect(tab.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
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
});
