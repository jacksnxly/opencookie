import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// A page whose restore could not be written permits nothing. Accept all after
// a failed narrower save grants exactly the stale stored decision, so it is a
// grant: the advertising script stays inert, the change event does not grant
// advertising, and the page still permits nothing.

const DECISION_KEY = "opencookie.consent";
const ADVERTISING_SRC = "https://ads.example.test/a.js";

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
  const seen: OpenCookieChangeDetail[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    seen.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  });
  return { document, localStorage, seen, window };
}

/** The decision an earlier visit stored through the bootstrap, as stored. */
async function storedDecision(granted: readonly string[]): Promise<string> {
  const earlier = page();
  const started = bootstrapOpenCookie({
    document: earlier.document,
    policyDefinition: TWO_PURPOSES,
  });
  try {
    await started.ready;
    const result = await started.client.savePreferences(granted);
    await settleAll();
    const raw = earlier.localStorage.getItem(DECISION_KEY);
    if (result.outcome !== "committed" || raw === null) {
      throw new Error("The earlier visit must store its decision.");
    }
    return raw;
  } finally {
    started.destroy();
    earlier.window.close();
  }
}

function declareAdvertising(document: Document): void {
  const script = document.createElement("script");
  script.type = "text/plain";
  script.setAttribute("data-src", ADVERTISING_SRC);
  script.setAttribute("data-oc-resource", "advertising-script");
  script.setAttribute("data-oc-category", "advertising");
  script.setAttribute("data-oc-purpose", "advertising");
  document.body.append(script);
}

function advertisingRan(document: Document): boolean {
  return (
    document.querySelector(
      'script[data-oc-active-resource="advertising-script"]',
    ) !== null
  );
}

function grantsAdvertising(events: readonly OpenCookieChangeDetail[]): boolean {
  return events.some((detail) => detail.permitted.includes("advertising"));
}

/** Storage that still removes items while every write throws quota. */
function fullStorage(tab: ReturnType<typeof page>): {
  readonly storage: WebStorage;
  readonly writes: () => number;
} {
  let attempted = 0;
  return {
    storage: {
      getItem: (key) => tab.localStorage.getItem(key),
      removeItem: (key) => {
        tab.localStorage.removeItem(key);
      },
      setItem: () => {
        attempted += 1;
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      },
    },
    writes: () => attempted,
  };
}

/** A returning visit that loads the stored grant with no room to write. */
async function stuckVisit() {
  const raw = await storedDecision(["advertising", "analytics"]);
  const tab = page();
  tab.localStorage.setItem(DECISION_KEY, raw);
  declareAdvertising(tab.document);
  const storage = fullStorage(tab);
  const started = bootstrapOpenCookie({
    document: tab.document,
    policyDefinition: TWO_PURPOSES,
    storage: storage.storage,
  });
  await started.ready;
  await settleAll();
  return { started, storage, tab };
}

function expectAdvertisingStaysBlocked(tab: ReturnType<typeof page>): void {
  expect(
    tab.document.querySelector(
      'script[type="text/plain"][data-oc-purpose="advertising"]',
    ),
  ).not.toBeNull();
  expect(advertisingRan(tab.document)).toBe(false);
  expect(grantsAdvertising(tab.seen)).toBe(false);
}

describe("Accept all after a failed narrower save on a stuck restore", () => {
  it("permits nothing through the public client", async () => {
    const { started, tab } = await stuckVisit();
    try {
      expect(started.client.getSnapshot()).toMatchObject({
        pendingGrant: { phase: "persistence" },
        runtime: { permittedPurposeIds: [] },
      });
      expectAdvertisingStaysBlocked(tab);

      await started.client.savePreferences(["analytics"]);
      await settleAll();
      expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
      expectAdvertisingStaysBlocked(tab);

      await started.client.acceptAll();
      await settleAll();

      expect(advertisingRan(tab.document)).toBe(false);
      expect(grantsAdvertising(tab.seen)).toBe(false);
      expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
    } finally {
      started.destroy();
      tab.window.close();
    }
  });

  it("permits nothing through the banner's Accept all button", async () => {
    const { started, storage, tab } = await stuckVisit();
    try {
      const accept = tab.document.querySelector<HTMLButtonElement>(
        '.oc-bar [data-oc-action="accept-all"]',
      );
      if (accept === null) {
        throw new Error("The banner must offer Accept all.");
      }
      expect(accept.textContent).toBe("Accept all");

      await started.client.savePreferences(["analytics"]);
      await settleAll();
      expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
      expect(advertisingRan(tab.document)).toBe(false);

      // The failed save leaves a current record, so the mount removes the
      // bar. This is still the Accept all button that bar wired up.
      const attempted = storage.writes();
      accept.click();
      await vi.waitFor(() => {
        expect(storage.writes()).toBeGreaterThan(attempted);
      });
      await settleAll();

      expect(advertisingRan(tab.document)).toBe(false);
      expect(grantsAdvertising(tab.seen)).toBe(false);
      expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
    } finally {
      started.destroy();
      tab.window.close();
    }
  });
});
