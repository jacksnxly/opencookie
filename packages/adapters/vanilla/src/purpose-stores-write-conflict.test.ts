import {
  type ConsentRuntimeDecisionResult,
  type OpenCookiePendingGrantRetryResult,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// Two tabs share one Web Storage. When another tab's write changes the stored
// decision first, a choice made in this tab is not written. The tab then
// reads what is stored and keeps permitting only what its last decision, the
// stored decision and the choice all grant, so a purpose's declared storage
// stays exactly while the stored decision still grants it. Each case reads two
// vendor keys, `ad_id` for advertising and `an_id` for analytics, at the
// moments it names. Tab 2 declares no purposeStores, so whatever is deleted,
// tab 1 deleted.

const DECISION_KEY = "opencookie.consent";
const STORES = { advertising: ["local:ad_*"], analytics: ["local:an_*"] };
const VENDOR_KEYS = { advertising: "ad_id", analytics: "an_id" } as const;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const settleAll = async () => {
  for (let turn = 0; turn < 5; turn += 1) await settle();
};

const THREE_PURPOSES: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: ["advertising", "analytics", "personalization"].map((id) => ({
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

const outcomeOf = (
  result: ConsentRuntimeDecisionResult | OpenCookiePendingGrantRetryResult,
) => ({
  codes:
    "diagnostics" in result
      ? (result.diagnostics ?? []).map(({ code }) => code)
      : [],
  outcome: result.outcome,
});

const NOT_WRITTEN = { codes: ["grant-write-conflict"], outcome: "pending" };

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
    policyDefinition: THREE_PURPOSES,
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

function hold() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/**
 * Two tabs that loaded the same stored decision and permit what it grants,
 * whose vendors wrote their IDs. Tab 2's signal waits while `held` holds it,
 * and fails once when `failNext` is set.
 */
async function twoTabs(granted: readonly ("advertising" | "analytics")[]) {
  const raw = await storedDecision(granted);
  const shared = sharedStorage();
  shared.setItem(DECISION_KEY, raw);
  const one = page(shared);
  const first = bootstrapOpenCookie({
    document: one.document,
    policyDefinition: THREE_PURPOSES,
    purposeStores: STORES,
    storage: shared,
  });
  await first.ready;
  await settleAll();
  const two = page(shared);
  const signal: { failNext: boolean; held?: Promise<void> } = {
    failNext: false,
  };
  const second = bootstrapOpenCookie({
    broadcast: async () => {
      if (signal.failNext) {
        signal.failNext = false;
        throw new Error("Signal endpoint unavailable.");
      }
      await signal.held;
    },
    document: two.document,
    policyDefinition: THREE_PURPOSES,
    storage: shared,
  });
  await second.ready;
  await settleAll();
  const expected = [...granted].sort();
  expect(first.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
    expected,
  );
  expect(second.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
    expected,
  );
  for (const purposeId of granted) {
    shared.setItem(VENDOR_KEYS[purposeId], "visitor-1");
  }
  return {
    close: () => {
      first.destroy();
      second.destroy();
      one.window.close();
      two.window.close();
    },
    first,
    one,
    second,
    shared,
    signal,
  };
}

/** The next page load, which applies what the tabs left stored. */
async function loadNext(shared: Storage) {
  const next = nextLoad(shared);
  const again = bootstrapOpenCookie({
    broadcast: () => Promise.resolve(),
    document: next.document,
    policyDefinition: THREE_PURPOSES,
    purposeStores: STORES,
  });
  await again.ready;
  await settleAll();
  return {
    close: () => {
      again.destroy();
      next.window.close();
    },
    method: again.client.getSnapshot().record?.method,
    next,
  };
}

const ALL_RESTORED = {
  permitted: ["advertising", "analytics", "personalization"],
  restored: true,
  revoked: [],
};

describe("a purpose's declared storage when another tab's write beats this tab's choice", () => {
  it("survives Accept all that loses to another tab's Accept all held in its broadcast, through that tab's commit and the next load", async () => {
    const tabs = await twoTabs(["analytics"]);
    const held = hold();
    tabs.signal.held = held.promise;
    const other = tabs.second.client.acceptAll();
    await settleAll();
    // The premise: tab 2's Accept all is stored as pending, held in its
    // broadcast.
    expect(tabs.second.client.getSnapshot().pendingGrant?.phase).toBe(
      "broadcast",
    );
    const before = tabs.one.seen.length;

    const choice = await tabs.first.client.acceptAll();
    await settleAll();

    // Tab 1's write lost, and the store still grants analytics, so tab 1
    // keeps permitting it and announces nothing.
    expect(outcomeOf(choice)).toEqual(NOT_WRITTEN);
    expect(tabs.first.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      ["analytics"],
    );
    expect(tabs.one.seen.slice(before)).toEqual([]);
    expect(tabs.one.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });

    held.release();
    expect(outcomeOf(await other)).toEqual({ codes: [], outcome: "committed" });
    await settleAll();

    expect(tabs.one.seen.slice(before)).toEqual([]);
    expect(tabs.one.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    const loaded = await loadNext(tabs.shared);
    expect(loaded.method).toBe("accept-all");
    expect(loaded.next.seen).toEqual([
      { ad_id: null, an_id: "visitor-1", detail: ALL_RESTORED },
    ]);
    expect(loaded.next.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    loaded.close();
    tabs.close();
  });

  it("survives a saved choice that loses to another tab's choice stuck after its signal failed, and the next load completes that choice", async () => {
    const tabs = await twoTabs(["analytics"]);
    tabs.signal.failNext = true;
    const stuck = await tabs.second.client.acceptAll();
    await settleAll();
    // The premise: tab 2's Accept all is stored as pending, and its signal
    // failed.
    expect(outcomeOf(stuck)).toEqual({
      codes: ["grant-signal-broadcast-failed"],
      outcome: "pending",
    });
    const before = tabs.one.seen.length;

    const choice = await tabs.first.client.savePreferences([
      "advertising",
      "analytics",
    ]);
    await settleAll();

    expect(outcomeOf(choice)).toEqual(NOT_WRITTEN);
    expect(tabs.first.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      ["analytics"],
    );
    expect(tabs.one.seen.slice(before)).toEqual([]);
    expect(tabs.one.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });

    const loaded = await loadNext(tabs.shared);
    expect(loaded.method).toBe("accept-all");
    expect(loaded.next.seen).toEqual([
      { ad_id: null, an_id: "visitor-1", detail: ALL_RESTORED },
    ]);
    expect(loaded.next.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    loaded.close();
    tabs.close();
  });

  it("is gone before a choice that leaves it out announces it revoked when that choice loses to another tab's", async () => {
    const tabs = await twoTabs(["analytics"]);
    const held = hold();
    tabs.signal.held = held.promise;
    const other = tabs.second.client.acceptAll();
    await settleAll();
    const before = tabs.one.seen.length;

    const choice = await tabs.first.client.savePreferences(["advertising"]);
    await settleAll();

    expect(outcomeOf(choice)).toEqual(NOT_WRITTEN);
    expect(tabs.one.seen.slice(before)).toEqual([
      {
        ad_id: null,
        an_id: null,
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
      },
    ]);
    expect(tabs.one.keys()).toEqual({ ad_id: null, an_id: null });

    held.release();
    await other;
    await settleAll();
    expect(tabs.one.keys()).toEqual({ ad_id: null, an_id: null });
    tabs.close();
  });

  it("survives for what another tab's stored choice still grants and is gone for what it refuses, before Accept all announces that revoked", async () => {
    const tabs = await twoTabs(["advertising", "analytics"]);
    expect(
      outcomeOf(await tabs.second.client.savePreferences(["advertising"])),
    ).toEqual({ codes: [], outcome: "committed" });
    await settleAll();
    // The premise: tab 2's narrowing is stored, and tab 1 has not adopted
    // it, so both vendor IDs are in place.
    expect(tabs.first.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      ["advertising", "analytics"],
    );
    expect(tabs.one.keys()).toEqual({ ad_id: "visitor-1", an_id: "visitor-1" });
    const before = tabs.one.seen.length;

    const choice = await tabs.first.client.acceptAll();
    await settleAll();

    expect(outcomeOf(choice)).toEqual(NOT_WRITTEN);
    expect(tabs.one.seen.slice(before)).toEqual([
      {
        ad_id: "visitor-1",
        an_id: null,
        detail: {
          permitted: ["advertising"],
          restored: false,
          revoked: ["analytics"],
        },
      },
    ]);
    expect(tabs.one.keys()).toEqual({ ad_id: "visitor-1", an_id: null });
    tabs.close();
  });

  it("survives a retry of the choice while the other tab's choice is in flight and after it is stored", async () => {
    const tabs = await twoTabs(["analytics"]);
    const held = hold();
    tabs.signal.held = held.promise;
    const other = tabs.second.client.acceptAll();
    await settleAll();
    expect(outcomeOf(await tabs.first.client.acceptAll())).toEqual(NOT_WRITTEN);
    await settleAll();
    expect(tabs.one.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    const before = tabs.one.seen.length;

    const during = await tabs.first.client.retryPendingGrant();
    await settleAll();

    expect(outcomeOf(during)).toEqual(NOT_WRITTEN);
    expect(tabs.one.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });

    held.release();
    expect(outcomeOf(await other)).toEqual({ codes: [], outcome: "committed" });
    await settleAll();
    const after = await tabs.first.client.retryPendingGrant();
    await settleAll();

    expect(outcomeOf(after)).toEqual(NOT_WRITTEN);
    expect(tabs.first.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      ["analytics"],
    );
    expect(tabs.one.seen.slice(before)).toEqual([]);
    expect(tabs.one.keys()).toEqual({ ad_id: null, an_id: "visitor-1" });
    tabs.close();
  });
});
