import type {
  PolicyDefinition,
  RegionProfileOptions,
  StorageLike,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type BootstrapOpenCookieOptions,
  type BootstrappedOpenCookie,
  type OpenCookieChangeDetail,
} from "./index.js";

// The settings panel and an objection under the opt-out-region default
// (owner's rule, 2026-12-01). The bar does not open while the default
// applies, so the launcher's panel is where the visitor sees the profile's
// purposes on and objects. An objection is an ordinary stored decision and
// wins at once; one whose write fails keeps the page blocked for the rest of
// the page (invariant 6).

const NOW = 1_700_000_000_000;
const STORAGE_KEY = "opencookie.consent";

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

/** What the analytics vendor writes, as the site declares it. */
const PURPOSE_STORES = { analytics: ["local:an_*"] };

const PERSISTENCE_FAILURE =
  "We could not save your choice. No additional optional services were enabled here. The next page may not know your choice.";

const settle = async (turns = 3) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

/** Web Storage kept in memory, shared by the pages of one visit. */
function memoryStorage() {
  const entries = new Map<string, string>();
  const state = { failWrites: false };
  const storage: StorageLike = {
    getItem: (key) => entries.get(key) ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
    setItem: (key, value) => {
      if (state.failWrites) throw new Error("The storage quota is exceeded.");
      entries.set(key, value);
    },
  };
  return { entries, state, storage };
}

type Memory = ReturnType<typeof memoryStorage>;

interface Announcement {
  /** What the analytics vendor had stored when the event was dispatched. */
  readonly analyticsStore: string | null;
  readonly detail: OpenCookieChangeDetail;
  /** Whether a decision was stored when the event was dispatched. */
  readonly stored: boolean;
}

interface Page {
  readonly announcements: Announcement[];
  readonly document: Document;
  /** For each reload, whether a decision was stored when it was asked for. */
  readonly reloads: boolean[];
  readonly window: Window;
}

function openPage(memory: Memory): Page {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = SCRIPTS;
  const document = window.document as unknown as Document;
  const announcements: Announcement[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    announcements.push({
      analyticsStore: window.localStorage.getItem("an_1"),
      detail: (event as CustomEvent<OpenCookieChangeDetail>).detail,
      stored: memory.entries.has(STORAGE_KEY),
    });
  });
  const reloads: boolean[] = [];
  vi.spyOn(window.location, "reload").mockImplementation(() => {
    reloads.push(memory.entries.has(STORAGE_KEY));
  });
  cleanups.push(() => {
    window.close();
  });
  return { announcements, document, reloads, window };
}

/** bootstrapOpenCookie with the profile, ready and settled. */
async function start(
  page: Page,
  memory: Memory,
  options: BootstrapOpenCookieOptions = {},
): Promise<BootstrappedOpenCookie> {
  let sequence = 0;
  const base: BootstrapOpenCookieOptions = {
    document: page.document,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
    policyDefinition: POLICY,
    storage: memory.storage,
    ...options,
  };
  const started = bootstrapOpenCookie({
    ...base,
    // The profile requires Global Privacy Control for its purposes. Wiring it
    // is not sending the signal.
    globalPrivacyControl: { purposeIds: PROFILE.optOutPurposeIds },
    regionProfile: PROFILE,
  });
  cleanups.push(() => {
    started.destroy();
  });
  await started.ready;
  await settle();
  return started;
}

/** The declared resources this page runs now. */
function active(page: Page): string[] {
  return [
    ...page.document.querySelectorAll<HTMLScriptElement>(
      "script[data-oc-active-resource]",
    ),
  ]
    .map((script) => script.dataset["ocActiveResource"] ?? "")
    .sort();
}

function accessOf(started: BootstrappedOpenCookie, resourceId: string) {
  const resource = started.client
    .getSnapshot()
    .runtime.effectiveAccess.resources.find(
      (candidate) => candidate.resourceId === resourceId,
    );
  return resource?.access === "allowed"
    ? { access: resource.access, basis: resource.basis }
    : { access: resource?.access };
}

/** Opens the choices from the launcher, as a visitor under the default would. */
async function openChoices(page: Page): Promise<HTMLDialogElement> {
  const launcher = page.document.querySelector<HTMLElement>(
    '[data-oc-action="open"]',
  );
  expect(launcher, "the launcher").not.toBeNull();
  launcher?.click();
  await settle();
  const panel =
    page.document.querySelector<HTMLDialogElement>("dialog.oc-panel");
  expect(panel?.open, "the settings panel is open").toBe(true);
  return panel as HTMLDialogElement;
}

function switchFor(panel: HTMLDialogElement, purposeId: string) {
  return panel.querySelector<HTMLInputElement>(
    `input[name="opencookie-purpose"][value="${purposeId}"]`,
  );
}

/** Turns a switch the way a visitor does, and tells the panel. */
function turn(panel: HTMLDialogElement, purposeId: string, on: boolean): void {
  const input = switchFor(panel, purposeId);
  expect(input, `the ${purposeId} switch`).not.toBeNull();
  if (input !== null && input.checked !== on) input.click();
}

/** Presses the panel's Save. */
function saveFrom(panel: HTMLDialogElement): void {
  const save = panel.querySelector<HTMLElement>('[data-oc-action="save"]');
  expect(save, "the panel's Save").not.toBeNull();
  save?.click();
}

/**
 * Presses the panel's Reject all. The panel has none today: Save, Withdraw
 * while a grant is stored, and Close. The brief asks for Reject all from the
 * launcher's panel, so this looks for the action the bar's Reject all
 * already carries, data-oc-action="reject-all", inside the panel. Whether
 * the panel offers it outside the default is not decided here.
 */
async function rejectAllFromPanel(page: Page): Promise<void> {
  const panel = await openChoices(page);
  const rejectAll = panel.querySelector<HTMLElement>(
    '[data-oc-action="reject-all"]',
  );
  expect(rejectAll, "the panel's Reject all").not.toBeNull();
  rejectAll?.click();
  await settle();
}

/** Counts each analytics script this page starts from now on. */
function watchStarts(page: Page): () => number {
  let starts = 0;
  const Observer = page.document.defaultView?.MutationObserver;
  if (Observer === undefined) throw new Error("The page needs observers.");
  const observer = new Observer((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (
          node.nodeType === 1 &&
          (node as Element).matches(
            'script[data-oc-active-resource="analytics-script"]',
          )
        ) {
          starts += 1;
        }
      }
    }
  });
  observer.observe(page.document, { childList: true, subtree: true });
  cleanups.push(() => {
    observer.disconnect();
  });
  return () => starts;
}

describe("the settings panel under the region profile default", () => {
  // Behaviour 4.
  it("opens from the launcher with analytics on and advertising off, and opening it decides nothing", async () => {
    const memory = memoryStorage();
    const page = openPage(memory);
    const started = await start(page, memory);

    const panel = await openChoices(page);

    expect(switchFor(panel, "analytics")?.checked).toBe(true);
    expect(switchFor(panel, "advertising")?.checked).toBe(false);
    // Opening the choices is not a choice: the default stays, unstored.
    expect(accessOf(started, "analytics-script")).toEqual({
      access: "allowed",
      basis: "opt-out-region",
    });
    expect(memory.entries.size).toBe(0);

    panel.querySelector<HTMLElement>('[data-oc-action="close"]')?.click();
    await settle();

    expect(accessOf(started, "analytics-script")).toEqual({
      access: "allowed",
      basis: "opt-out-region",
    });
    expect(page.document.querySelector(".oc-bar")).toBeNull();
    expect(memory.entries.size).toBe(0);
  });

  it("stores nothing when the panel is saved unchanged: the default stays, and analytics still runs under it after a reload", async () => {
    const memory = memoryStorage();
    const page = openPage(memory);
    const started = await start(page, memory);

    const panel = await openChoices(page);
    const announced = page.announcements.length;
    saveFrom(panel);
    await settle();

    expect(memory.entries.size).toBe(0);
    expect(started.client.getSnapshot().record).toBeUndefined();
    expect(panel.open).toBe(false);
    expect(page.announcements.length).toBe(announced);
    expect(accessOf(started, "analytics-script")).toEqual({
      access: "allowed",
      basis: "opt-out-region",
    });

    const reloaded = openPage(memory);
    const again = await start(reloaded, memory);

    expect(active(reloaded)).toEqual(["analytics-script"]);
    expect(accessOf(again, "analytics-script")).toEqual({
      access: "allowed",
      basis: "opt-out-region",
    });
    expect(reloaded.document.querySelector(".oc-bar")).toBeNull();
  });

  it("stores the switches as shown once the visitor changes one: advertising turned on stores both, and both run on that consent after a reload", async () => {
    const memory = memoryStorage();
    const page = openPage(memory);
    const started = await start(page, memory);

    const panel = await openChoices(page);
    turn(panel, "advertising", true);
    saveFrom(panel);
    await settle();

    const { lastPersistenceStatus, record } = started.client.getSnapshot();
    expect(lastPersistenceStatus).toBe("confirmed");
    expect(record?.method).toBe("granular");
    expect(
      Object.fromEntries(
        (record?.decisions ?? []).map((decision) => [
          decision.purposeId,
          decision.value,
        ]),
      ),
    ).toEqual({ advertising: "granted", analytics: "granted" });
    expect(memory.entries.has(STORAGE_KEY)).toBe(true);

    const reloaded = openPage(memory);
    const again = await start(reloaded, memory);

    expect(active(reloaded)).toEqual([
      "advertising-script",
      "analytics-script",
    ]);
    expect(accessOf(again, "analytics-script")).toEqual({
      access: "allowed",
      basis: "explicit-consent",
    });
    expect(accessOf(again, "advertising-script")).toEqual({
      access: "allowed",
      basis: "explicit-consent",
    });
    expect(reloaded.document.querySelector(".oc-bar")).toBeNull();
  });

  it("treats a switch turned off and on again as no change: Save stores nothing", async () => {
    const memory = memoryStorage();
    const page = openPage(memory);
    const started = await start(page, memory);

    const panel = await openChoices(page);
    turn(panel, "analytics", false);
    turn(panel, "analytics", true);
    saveFrom(panel);
    await settle();

    expect(memory.entries.size).toBe(0);
    expect(started.client.getSnapshot().record).toBeUndefined();
  });

  it("stores analytics denied when its switch is turned off and saved, and analytics stays blocked after a reload", async () => {
    const memory = memoryStorage();
    const page = openPage(memory);
    const started = await start(page, memory);

    const panel = await openChoices(page);
    turn(panel, "analytics", false);
    saveFrom(panel);
    await settle();

    const { record } = started.client.getSnapshot();
    expect(record?.method).toBe("granular");
    expect(
      Object.fromEntries(
        (record?.decisions ?? []).map((decision) => [
          decision.purposeId,
          decision.value,
        ]),
      ),
    ).toMatchObject({ analytics: "denied" });

    const reloaded = openPage(memory);
    const again = await start(reloaded, memory);

    expect(active(reloaded)).toEqual([]);
    expect(accessOf(again, "analytics-script").access).toBe("blocked");
    expect(reloaded.document.querySelector(".oc-bar")).toBeNull();
  });
});

// Behaviour 5 (invariant 6).
describe("Reject all under the region profile default", () => {
  it("narrows at once from the launcher's panel: the vendor's storage goes before analytics is announced revoked, and the page reloads once the reject-all is stored", async () => {
    const memory = memoryStorage();
    const page = openPage(memory);
    const started = await start(page, memory, {
      purposeStores: PURPOSE_STORES,
    });
    expect(active(page)).toEqual(["analytics-script"]);
    // The analytics vendor writes once it runs under the default.
    page.window.localStorage.setItem("an_1", "{}");
    const starts = watchStarts(page);

    await rejectAllFromPanel(page);

    const revoking = page.announcements.filter(({ detail }) =>
      detail.revoked.includes("analytics"),
    );
    expect(revoking).toEqual([
      {
        analyticsStore: null,
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
        // Announced as soon as the page enforces it, before the write lands.
        stored: false,
      },
    ]);
    expect(accessOf(started, "analytics-script")).toEqual({
      access: "blocked",
    });
    expect(started.client.getSnapshot()).toMatchObject({
      lastPersistenceStatus: "confirmed",
      record: { method: "reject-all" },
    });
    expect(memory.entries.has(STORAGE_KEY)).toBe(true);
    // Today's reload for a script the page started: once, after the store.
    expect(page.reloads).toEqual([true]);
    expect(starts()).toBe(0);
  });

  it("keeps analytics blocked, with no bar, after a reload with that reject-all", async () => {
    const memory = memoryStorage();
    const first = openPage(memory);
    await start(first, memory);
    await rejectAllFromPanel(first);
    expect(memory.entries.has(STORAGE_KEY)).toBe(true);

    const reloaded = openPage(memory);
    const again = await start(reloaded, memory);

    expect(active(reloaded)).toEqual([]);
    expect(accessOf(again, "analytics-script")).toEqual({ access: "blocked" });
    expect(again.client.getSnapshot().record?.method).toBe("reject-all");
    expect(reloaded.document.querySelector(".oc-bar")).toBeNull();
    expect(
      reloaded.document.querySelector('[data-oc-action="open"]'),
    ).not.toBeNull();
    expect(
      reloaded.announcements.flatMap(({ detail }) => detail.permitted),
    ).toEqual([]);
  });

  it("stays blocked with today's save-failure notice when the reject-all cannot be stored, and nothing brings the default back on this page", async () => {
    const memory = memoryStorage();
    const page = openPage(memory);
    const started = await start(page, memory);
    expect(active(page)).toEqual(["analytics-script"]);
    const starts = watchStarts(page);
    memory.state.failWrites = true;

    await rejectAllFromPanel(page);

    expect(page.document.querySelector('[role="alert"]')?.textContent).toBe(
      PERSISTENCE_FAILURE,
    );
    expect(accessOf(started, "analytics-script")).toEqual({
      access: "blocked",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(memory.entries.size).toBe(0);
    const announced = page.announcements.length;
    expect(page.announcements.at(-1)?.detail).toEqual({
      permitted: [],
      restored: false,
      revoked: ["analytics"],
    });

    // Every way this page reads the cleared store again.
    await started.client.refresh();
    await started.client.initialize();
    page.window.dispatchEvent(
      new page.window.StorageEvent("storage", { key: STORAGE_KEY }),
    );
    page.window.document.dispatchEvent(
      new page.window.Event("visibilitychange"),
    );
    // A page restored from the back-forward cache.
    const pageShow = new page.window.Event("pageshow");
    Object.defineProperty(pageShow, "persisted", { value: true });
    page.window.dispatchEvent(pageShow);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await settle();

    expect(accessOf(started, "analytics-script")).toEqual({
      access: "blocked",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(page.announcements.slice(announced)).toEqual([]);
    expect(starts()).toBe(0);
    // A reload would load the default again, since the next load cannot
    // know the objection (plan); a failed write does not reload today.
    expect(page.reloads).toEqual([]);
    expect(memory.entries.size).toBe(0);
  });

  it("an unchanged Save lets the site open the settings again", async () => {
    const memory = memoryStorage();
    const page = openPage(memory);
    const started = await start(page, memory);

    const panel = await openChoices(page);
    const announced = page.announcements.length;
    saveFrom(panel);
    await settle();

    expect(started.client.getSnapshot().preferencesOpen).toBe(false);
    expect(memory.entries.size).toBe(0);
    expect(page.announcements.length).toBe(announced);

    started.client.openPreferences();
    await settle();

    expect(started.client.getSnapshot().preferencesOpen).toBe(true);
    expect(
      page.document.querySelector<HTMLDialogElement>("dialog.oc-panel")?.open,
    ).toBe(true);
  });
});
