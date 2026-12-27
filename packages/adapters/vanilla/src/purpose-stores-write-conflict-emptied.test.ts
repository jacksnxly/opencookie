import {
  type ConsentRuntimeDecisionResult,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// Two tabs share one Web Storage. A choice made in tab 1 loses to tab 2's
// write, and tab 1 keeps permitting what the stored decision still grants.
// When the stored decision is then removed (by another page, the site, or the
// visitor clearing site data), tab 1 must not keep running that purpose with
// nothing stored: like any tab that holds a decision, it reloads.

const DECISION_KEY = "opencookie.consent";
const STORES = { advertising: ["local:ad_*"], analytics: ["local:an_*"] };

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

/** A tab whose reloads are counted. Two tabs can share one Web Storage. */
function page(shared?: Storage) {
  const window = new Window({ url: "https://shop.example.test/" });
  if (shared !== undefined) {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: shared,
    });
  }
  window.document.body.innerHTML = "<main></main>";
  const reload = vi
    .spyOn(window.location, "reload")
    .mockImplementation(() => undefined);
  const document = window.document as unknown as Document;
  const localStorage = (window as unknown as { localStorage: Storage })
    .localStorage;
  return { document, localStorage, reload, window };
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

/**
 * Two tabs that loaded a stored decision granting analytics, whose vendor
 * wrote its ID. Tab 2's signal waits while `held` holds it.
 */
async function twoTabs() {
  const shared = sharedStorage();
  shared.setItem(DECISION_KEY, await storedDecision(["analytics"]));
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
  const signal: { held?: Promise<void> } = {};
  const second = bootstrapOpenCookie({
    broadcast: async () => {
      await signal.held;
    },
    document: two.document,
    policyDefinition: THREE_PURPOSES,
    storage: shared,
  });
  await second.ready;
  await settleAll();
  shared.setItem("an_id", "visitor-1");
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

describe("a tab whose choice lost to another tab's write, once the stored decision is removed", () => {
  it("reloads rather than keep running what it kept with nothing stored", async () => {
    const tabs = await twoTabs();
    let release = () => {};
    tabs.signal.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const other = tabs.second.client.acceptAll();
    await settleAll();
    expect(outcomeOf(await tabs.first.client.acceptAll())).toEqual({
      codes: ["grant-write-conflict"],
      outcome: "pending",
    });
    await settleAll();
    // The premise: tab 1 keeps analytics and its vendor's ID, and has not
    // reloaded.
    expect(tabs.first.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      ["analytics"],
    );
    expect(tabs.shared.getItem("an_id")).toBe("visitor-1");
    expect(tabs.one.reload).not.toHaveBeenCalled();

    tabs.shared.removeItem(DECISION_KEY);
    tabs.one.window.dispatchEvent(new tabs.one.window.Event("storage"));

    await vi.waitFor(
      () => {
        expect(tabs.one.reload).toHaveBeenCalledTimes(1);
      },
      { interval: 50, timeout: 3000 },
    );
    release();
    await other;
    tabs.close();
  });

  it("reloads also after an earlier decision ran out while it held none", async () => {
    const shared = sharedStorage();
    shared.setItem(DECISION_KEY, await storedDecision(["analytics"]));
    let now = Date.now();
    const open = async () => {
      const tab = page(shared);
      const { client, destroy, ready } = bootstrapOpenCookie({
        document: tab.document,
        now: () => now,
        policyDefinition: THREE_PURPOSES,
        storage: shared,
      });
      await ready;
      await settleAll();
      return {
        ...tab,
        client,
        close: () => {
          destroy();
          tab.window.close();
        },
        permitted: () => client.getSnapshot().runtime.permittedPurposeIds,
      };
    };
    const one = await open();
    /** A new tab's Accept all beats tab 1's, which keeps analytics. */
    const beaten = async () => {
      const other = await open();
      expect(outcomeOf(await other.client.acceptAll()).outcome).toBe(
        "committed",
      );
      await settleAll();
      expect(outcomeOf(await one.client.acceptAll())).toEqual({
        codes: ["grant-write-conflict"],
        outcome: "pending",
      });
      await settleAll();
      expect(one.permitted()).toEqual(["analytics"]);
      other.close();
    };
    await beaten();
    now += 1_000 * 86_400_000;
    await one.client.refresh();
    await settleAll();
    expect(one.permitted()).toEqual([]);
    expect(
      outcomeOf(await one.client.savePreferences(["analytics"])).outcome,
    ).toBe("committed");
    await settleAll();
    await beaten();
    one.reload.mockClear();

    shared.removeItem(DECISION_KEY);
    one.window.dispatchEvent(new one.window.Event("storage"));

    await vi.waitFor(
      () => {
        expect(one.reload).toHaveBeenCalledTimes(1);
      },
      { interval: 50, timeout: 3000 },
    );
    one.close();
  });
});
