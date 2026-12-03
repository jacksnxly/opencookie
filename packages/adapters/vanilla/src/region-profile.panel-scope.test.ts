import type {
  PolicyDefinition,
  RegionProfileOptions,
  StorageLike,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie, type BootstrappedOpenCookie } from "./index.js";

// The settings offer Reject all only while a region profile's opt-out
// default applies, since the bar never opens there (ruling, 2026-12-01).
// Once a choice is stored, or where the region is not listed, the settings
// are today's: Save, Withdraw while a grant is stored, and Close, with the
// switches following the stored choice.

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
function memoryStorage(): StorageLike {
  const entries = new Map<string, string>();
  return {
    getItem: (key) => entries.get(key) ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
    setItem: (key, value) => {
      entries.set(key, value);
    },
  };
}

/** A page of the site, started with the profile, ready and settled. */
async function openPage(
  storage: StorageLike,
  regionProfile: RegionProfileOptions = PROFILE,
): Promise<{
  readonly document: Document;
  readonly started: BootstrappedOpenCookie;
}> {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = SCRIPTS;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const document = window.document as unknown as Document;
  let sequence = 0;
  const started = bootstrapOpenCookie({
    document,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
    globalPrivacyControl: { purposeIds: regionProfile.optOutPurposeIds },
    policyDefinition: POLICY,
    regionProfile,
    storage,
  });
  cleanups.push(() => {
    started.destroy();
    window.close();
  });
  await started.ready;
  await settle();
  return { document, started };
}

/** Opens the settings from the entry point the page shows, and reads them. */
async function settingsFrom(document: Document, entry: string) {
  document.querySelector<HTMLElement>(`[data-oc-action="${entry}"]`)?.click();
  await settle();
  const panel = document.querySelector<HTMLDialogElement>("dialog.oc-panel");
  expect(panel?.open, "the settings are open").toBe(true);
  return {
    actions: [
      ...(panel?.querySelectorAll<HTMLElement>("[data-oc-action]") ?? []),
    ].map((control) => control.dataset["ocAction"]),
    switches: Object.fromEntries(
      [
        ...(panel?.querySelectorAll<HTMLInputElement>(
          'input[name="opencookie-purpose"]',
        ) ?? []),
      ].map((input) => [input.value, input.checked]),
    ),
  };
}

describe("the settings outside the region profile default", () => {
  it("offer Reject all under the default, and no longer once the visitor saved a choice on the page", async () => {
    const { document } = await openPage(memoryStorage());

    const underDefault = await settingsFrom(document, "open");
    expect(underDefault.actions).toEqual(["save", "reject-all", "close"]);
    // A choice is made before Save, so Save stores it.
    const advertising = document.querySelector<HTMLInputElement>(
      'dialog.oc-panel input[name="opencookie-purpose"][value="advertising"]',
    );
    expect(advertising).not.toBeNull();
    advertising?.click();
    document
      .querySelector<HTMLElement>('dialog.oc-panel [data-oc-action="save"]')
      ?.click();
    await settle();

    expect(await settingsFrom(document, "open")).toEqual({
      actions: ["save", "withdraw", "close"],
      switches: { advertising: true, analytics: true },
    });
  });

  it("keep offering Reject all after an unchanged Save under the default", async () => {
    const { document } = await openPage(memoryStorage());

    await settingsFrom(document, "open");
    document
      .querySelector<HTMLElement>('dialog.oc-panel [data-oc-action="save"]')
      ?.click();
    await settle();

    expect(await settingsFrom(document, "open")).toEqual({
      actions: ["save", "reject-all", "close"],
      switches: { advertising: false, analytics: true },
    });
  });

  it("offer no Reject all, and follow the stored choice, after a reload with a reject-all stored in a listed region", async () => {
    const storage = memoryStorage();
    const first = await openPage(storage);
    await first.started.client.rejectAll();
    await settle();

    const { document } = await openPage(storage);

    expect(await settingsFrom(document, "open")).toEqual({
      actions: ["save", "close"],
      switches: { advertising: false, analytics: false },
    });
  });

  it("offer no Reject all when the bar opens them where the visitor's region is not listed", async () => {
    const { document } = await openPage(memoryStorage(), {
      ...PROFILE,
      region: "CA",
    });
    expect(document.querySelector(".oc-bar")).not.toBeNull();

    expect(await settingsFrom(document, "settings")).toEqual({
      actions: ["save", "close"],
      switches: { advertising: false, analytics: false },
    });
  });

  it("store a refusal of every optional purpose when the settings the bar opens are saved with nothing ticked, where the visitor's region is not listed", async () => {
    const { document, started } = await openPage(memoryStorage(), {
      ...PROFILE,
      region: "CA",
    });
    expect(document.querySelector(".oc-bar")).not.toBeNull();

    await settingsFrom(document, "settings");
    document
      .querySelector<HTMLElement>('dialog.oc-panel [data-oc-action="save"]')
      ?.click();
    await settle();

    const { lastPersistenceStatus, record } = started.client.getSnapshot();
    expect(lastPersistenceStatus).toBe("confirmed");
    expect(record?.method).toBe("granular");
    expect(record?.decisions.length).toBeGreaterThan(0);
    expect(record?.decisions.map((decision) => decision.value)).toEqual(
      record?.decisions.map(() => "denied"),
    );
    expect(document.querySelector(".oc-bar")).toBeNull();
  });
});
