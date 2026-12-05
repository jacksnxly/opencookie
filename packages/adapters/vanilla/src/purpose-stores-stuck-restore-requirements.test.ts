import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// A purpose that requires another runs only while that one is granted too.
// After a restore stuck at load, a choice that fails to save keeps the storage
// of a purpose only when it grants every purpose that one requires; otherwise
// the storage goes at once, as for a purpose the choice leaves out.

const DECISION_KEY = "opencookie.consent";
const STORES = { advertising: ["local:ad_*"], analytics: ["local:an_*"] };

const settleAll = async () => {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const ANALYTICS_REQUIRES_ADVERTISING: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: ["advertising", "analytics"].map((id) => ({
    dataCategoryIds: ["usage-event"],
    ...(id === "analytics" ? { dependsOn: ["advertising"] } : {}),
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

afterEach(() => {
  vi.restoreAllMocks();
});

function page() {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const document = window.document as unknown as Document;
  const localStorage = (window as unknown as { localStorage: Storage })
    .localStorage;
  return { document, localStorage, window };
}

/** A returning visit whose restore of both purposes is stuck: no room to write. */
async function stuckVisit() {
  const earlier = page();
  const first = bootstrapOpenCookie({
    document: earlier.document,
    policyDefinition: ANALYTICS_REQUIRES_ADVERTISING,
  });
  await first.ready;
  const stored = await first.client.acceptAll();
  await settleAll();
  const raw = earlier.localStorage.getItem(DECISION_KEY);
  first.destroy();
  earlier.window.close();
  if (stored.outcome !== "committed" || raw === null) {
    throw new Error("The earlier visit must store its decision.");
  }

  const tab = page();
  tab.localStorage.setItem(DECISION_KEY, raw);
  tab.localStorage.setItem("ad_id", "visitor-2");
  tab.localStorage.setItem("an_id", "visitor-1");
  const started = bootstrapOpenCookie({
    document: tab.document,
    policyDefinition: ANALYTICS_REQUIRES_ADVERTISING,
    purposeStores: STORES,
    storage: {
      getItem: (key: string) => tab.localStorage.getItem(key),
      removeItem: (key: string) => {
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
  // The premise: the restore is stuck and both vendors' keys are kept.
  expect(started.client.getSnapshot().pendingGrant?.phase).toBe("persistence");
  expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  expect(tab.localStorage.getItem("ad_id")).toBe("visitor-2");
  expect(tab.localStorage.getItem("an_id")).toBe("visitor-1");
  return { started, tab };
}

describe("a purpose that requires another, after a restore stuck at load", () => {
  it("loses its storage at once when a failed choice grants it without the purpose it requires", async () => {
    const { started, tab } = await stuckVisit();

    await started.client.savePreferences(["analytics"]);
    await settleAll();

    // Analytics cannot run without advertising, which the choice leaves out.
    expect(tab.localStorage.getItem("ad_id")).toBeNull();
    expect(tab.localStorage.getItem("an_id")).toBeNull();
    started.destroy();
    tab.window.close();
  });

  it("keeps both when a failed choice grants analytics with the advertising it requires", async () => {
    const { started, tab } = await stuckVisit();

    await started.client.savePreferences(["advertising", "analytics"]);
    await settleAll();

    expect(tab.localStorage.getItem("ad_id")).toBe("visitor-2");
    expect(tab.localStorage.getItem("an_id")).toBe("visitor-1");
    started.destroy();
    tab.window.close();
  });
});
