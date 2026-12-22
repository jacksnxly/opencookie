import type {
  PolicyDefinition,
  RegionProfileOptions,
  StorageLike,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie, type BootstrappedOpenCookie } from "./index.js";

// A choice attempted while the page shows the opt-out region default, on a page
// started with bootstrapOpenCookie. Core's tests pin the rule itself. These pin
// what the visitor's page does with it: which scripts start, what the site's
// broadcast hears, and what is stored.

const NOW = 1_700_000_000_000;

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    {
      dataCategoryIds: ["usage-event"],
      disclosure: "Measures how the site is used.",
      id: "analytics",
      label: "Analytics",
      operationIds: ["measure"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["thirteen-months"],
    },
    {
      dataCategoryIds: ["usage-event"],
      disclosure: "Shows advertising.",
      id: "advertising",
      label: "Advertising",
      operationIds: ["measure"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["thirteen-months"],
    },
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

/** Analytics runs in the United States until the visitor objects. */
const PROFILE: RegionProfileOptions = {
  optOutPurposeIds: ["analytics"],
  optOutRegions: ["US"],
  region: "US-CA",
};

const SCRIPTS = [
  '<script type="text/plain" data-src="https://metrics.example.test/m.js"',
  ' data-oc-resource="analytics-script" data-oc-category="analytics"></script>',
  '<script type="text/plain" data-src="https://ads.example.test/a.js"',
  ' data-oc-resource="advertising-script" data-oc-category="advertising"></script>',
].join("");

/** Longer than the storage watch's settle delay and its first checks. */
const WATCH_MS = 700;

const settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

/** The origin's Web Storage, which every tab of the visit shares. */
function sharedStorage() {
  const entries = new Map<string, string>();
  const writes: string[] = [];
  const storage: StorageLike = {
    getItem: (key) => entries.get(key) ?? null,
    removeItem: (key) => {
      writes.push(`remove:${key}`);
      entries.delete(key);
    },
    setItem: (key, value) => {
      writes.push(`write:${key}`);
      entries.set(key, value);
    },
  };
  return { entries, storage, writes };
}

type Shared = ReturnType<typeof sharedStorage>;

interface Tab {
  readonly document: Document;
  /** The purposes of each broadcast call. */
  readonly heard: string[];
  /** Every declared resource that was ever put on the page to run. */
  readonly ran: Set<string>;
  readonly started: BootstrappedOpenCookie;
}

type Client = BootstrappedOpenCookie["client"];

/** One tab in a listed region, whose BroadcastChannel reaches the others. */
function openTab(name: string, shared: Shared): Tab {
  const window = new Window({ url: "https://shop.example.test/" });
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: globalThis.BroadcastChannel,
  });
  window.document.body.innerHTML = SCRIPTS;
  const document = window.document as unknown as Document;
  const ran = new Set<string>();
  const observer = new window.MutationObserver(() => {
    for (const id of active(document)) ran.add(id);
  });
  observer.observe(window.document, { childList: true, subtree: true });
  const heard: string[] = [];
  let sequence = 0;
  const started = bootstrapOpenCookie({
    broadcast: (effect) => {
      heard.push(`[${effect.runtime.permittedPurposeIds.join(",")}]`);
      return Promise.resolve();
    },
    document,
    globalPrivacyControl: { purposeIds: PROFILE.optOutPurposeIds },
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => NOW,
    policyDefinition: POLICY,
    regionProfile: PROFILE,
    storage: shared.storage,
  });
  cleanups.push(() => {
    observer.disconnect();
    started.destroy();
    window.close();
  });
  return { document, heard, ran, started };
}

/** The declared resources a page runs now. */
function active(document: Document): string[] {
  return [
    ...document.querySelectorAll<HTMLScriptElement>(
      "script[data-oc-active-resource]",
    ),
  ]
    .map((script) => script.dataset["ocActiveResource"] ?? "")
    .sort();
}

const permitted = (tab: Tab) =>
  tab.started.client.getSnapshot().runtime.permittedPurposeIds;

const underDefault = (client: Client) =>
  client
    .getSnapshot()
    .runtime.effectiveAccess.resources.some(
      (resource) =>
        resource.access === "allowed" && resource.basis === "opt-out-region",
    );

/** A save the runtime rejects: it names a purpose the policy does not have. */
const rejectedSave = (client: Client) =>
  client.savePreferences(["analytics", "not-a-purpose"]);

describe("a choice from a listener of the region default's first publication", () => {
  for (const [name, choose, outcome, method] of [
    [
      "withdraw",
      (client: Client) => client.withdrawConsent(),
      "committed",
      // There is no grant to withdraw: it is stored as a refusal.
      "reject-all",
    ],
    [
      "reject all",
      (client: Client) => client.rejectAll(),
      "committed",
      "reject-all",
    ],
    ["a rejected save", rejectedSave, "rejected", undefined],
  ] as const) {
    it(`${name}: nothing optional ever runs, and the site hears only that nothing is permitted`, async () => {
      const shared = sharedStorage();
      const tab = openTab("a", shared);
      let choice: Promise<{ readonly outcome: string }> | undefined;
      tab.started.client.subscribe(() => {
        if (choice === undefined && underDefault(tab.started.client)) {
          choice = choose(tab.started.client);
        }
      });
      await tab.started.ready;
      const result = await choice;
      await settle();

      expect(result?.outcome).toBe(outcome);
      expect(permitted(tab)).toEqual([]);
      expect(active(tab.document)).toEqual([]);
      // The default's script never started, and the site never heard of it.
      expect([...tab.ran]).toEqual([]);
      expect(new Set(tab.heard)).toEqual(new Set(["[]"]));
      expect(tab.started.client.getSnapshot().record?.method).toBe(method);
    });
  }

  it("accept all: both purposes run on the visitor's grant", async () => {
    const tab = openTab("a", sharedStorage());
    let choice: ReturnType<Client["acceptAll"]> | undefined;
    tab.started.client.subscribe(() => {
      if (choice === undefined && underDefault(tab.started.client)) {
        choice = tab.started.client.acceptAll();
      }
    });
    await tab.started.ready;
    const result = await choice;
    await settle();

    expect(result?.outcome).toBe("committed");
    expect(underDefault(tab.started.client)).toBe(false);
    expect(active(tab.document)).toEqual([
      "advertising-script",
      "analytics-script",
    ]);
    expect(tab.heard.at(-1)).toBe("[advertising,analytics]");
  });
});

describe("a rejected save while another tab has stored a grant", () => {
  it("ends this tab's default, and the stored grant still reaches it", async () => {
    const shared = sharedStorage();
    const tabA = openTab("a", shared);
    await tabA.started.ready;
    await settle();
    expect(active(tabA.document)).toEqual(["analytics-script"]);
    const tabB = openTab("b", shared);
    await tabB.started.ready;
    await settle();

    await tabB.started.client.acceptAll();
    expect(tabA.started.client.getSnapshot().record).toBeUndefined();
    const result = await rejectedSave(tabA.started.client);

    expect(result.outcome).toBe("rejected");
    expect(underDefault(tabA.started.client)).toBe(false);
    await settle(WATCH_MS);
    expect(tabA.started.client.getSnapshot().record?.method).toBe("accept-all");
    expect(active(tabA.document)).toEqual([
      "advertising-script",
      "analytics-script",
    ]);
  });
});
