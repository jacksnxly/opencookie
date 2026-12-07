import type {
  OpenCookie,
  PolicyDefinition,
  PolicyPurposeDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import {
  bootstrapOpenCookie,
  VANILLA_COPY_DE,
  type VanillaOpenCookieCopy,
} from "./index.js";

// After a start that could not read the stored choice, a save in the settings
// keeps off each purpose the stored choice does not grant: the page could not
// check it. An alert says the choice is saved and names what stays off for
// now, with the settings to turn it on and a close that leaves it off.

const purpose = (id: string, label: string): PolicyPurposeDefinition => ({
  dataCategoryIds: ["usage-event"],
  disclosure: `${label} for this site.`,
  id,
  label,
  operationIds: ["aggregate-measurement"],
  providerIds: ["site-operator"],
  recipientIds: ["site-operator"],
  retentionIds: ["session"],
});

const POLICY: PolicyDefinition = {
  categories: [{ id: "optional", purposeIds: ["analytics", "marketing"] }],
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "aggregate-measurement" }],
  presentationRootCategoryIds: ["optional"],
  providers: [{ id: "site-operator" }],
  purposes: [
    purpose("analytics", "Analytics"),
    purpose("marketing", "Marketing"),
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "session" }],
};

const STORAGE_KEY = "kept-off";

function idGenerator(): (kind: "record" | "transition") => string {
  let sequence = 0;
  return (kind) => `${kind}-${String(++sequence)}`;
}

async function settleDom(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * A page over the choice `earlier` stores, a save with only Analytics on
 * unless given, whose first access to `localStorage` throws when `readable` is
 * false, as a browser whose storage is briefly blocked does.
 */
async function page(
  readable: boolean,
  copy?: VanillaOpenCookieCopy,
  earlierChoice: (client: OpenCookie) => Promise<unknown> = (client) =>
    client.savePreferences(["analytics"]),
) {
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  const storage = window.localStorage;
  const earlier = bootstrapOpenCookie({
    document,
    idGenerator: idGenerator(),
    now: () => 1_700_000_000_000,
    policyDefinition: POLICY,
    storage,
    storageKey: STORAGE_KEY,
  });
  await earlier.ready;
  await earlierChoice(earlier.client);
  earlier.destroy();
  let accesses = 0;
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get: () => {
      accesses += 1;
      if (!readable && accesses === 1) {
        const error = new Error("Browser storage is temporarily blocked.");
        error.name = "SecurityError";
        throw error;
      }
      return storage;
    },
  });
  const started = bootstrapOpenCookie({
    document,
    idGenerator: idGenerator(),
    now: () => 1_700_000_000_001,
    policyDefinition: POLICY,
    storageKey: STORAGE_KEY,
    ...(copy === undefined ? {} : { copy }),
  });
  await started.ready;
  expect(started.client.getSnapshot().readiness).toBe(
    readable ? "ready" : "invalid",
  );
  const click = (selector: string) => {
    const control = document.querySelector<HTMLElement>(selector);
    if (control === null) throw new Error(`No ${selector} on the page.`);
    control.click();
  };
  const purposeInput = (id: string) => {
    const input = document.querySelector<HTMLInputElement>(
      `input[name="opencookie-purpose"][value="${id}"]`,
    );
    if (input === null) throw new Error(`No switch for ${id}.`);
    return input;
  };
  /** Opens the settings from the launcher, or the bar on a page that prompts. */
  const saveWithOnly = async (ids: readonly string[]) => {
    click('[data-oc-action="open"], [data-oc-action="settings"]');
    await settleDom();
    for (const id of ["analytics", "marketing"]) {
      if (purposeInput(id).checked !== ids.includes(id))
        purposeInput(id).click();
    }
    click('dialog [data-oc-action="save"]');
    await settleDom();
  };
  return {
    click,
    client: started.client,
    document,
    permitted: () => started.client.getSnapshot().runtime.permittedPurposeIds,
    purposeInput,
    saveWithOnly,
    alert: () =>
      document.querySelector('.oc-notice [role="alert"]')?.textContent ?? null,
    stored: () => storage.getItem(STORAGE_KEY),
  };
}

describe("a save in the settings after a start that could not read the stored choice", () => {
  it("that turns Marketing on over a stored save with only Analytics on saves Analytics off, names Marketing as off for now, and its Settings turn Marketing on", async () => {
    const shop = await page(false);

    await shop.saveWithOnly(["marketing"]);

    expect(shop.permitted()).toEqual([]);
    expect(shop.alert()).toBe(
      "Saved. This page could not check your earlier choice. Off for now: Marketing.",
    );
    shop.click('.oc-notice [data-oc-action="settings"]');
    await settleDom();
    expect(shop.document.querySelector(".oc-notice")).toBeNull();
    expect(shop.purposeInput("marketing").checked).toBe(false);
    shop.purposeInput("marketing").click();
    shop.click('dialog [data-oc-action="save"]');
    await settleDom();
    expect(shop.permitted()).toEqual(["marketing"]);
    expect(shop.alert()).toBeNull();
  });

  it("that turns Marketing on over a stored Reject all keeps the Reject all and names Marketing", async () => {
    const shop = await page(false, undefined, (client) => client.rejectAll());
    const stored = shop.stored();

    await shop.saveWithOnly(["marketing"]);

    expect(shop.permitted()).toEqual([]);
    expect(shop.stored()).toBe(stored);
    expect(shop.alert()).toBe(
      "Saved. This page could not check your earlier choice. Off for now: Marketing.",
    );
  });

  it("closes the notice with Marketing still off", async () => {
    const shop = await page(false);
    await shop.saveWithOnly(["marketing"]);
    const stored = shop.stored();

    shop.click('.oc-notice [data-oc-action="dismiss"]');
    await settleDom();

    expect(shop.document.querySelector(".oc-notice")).toBeNull();
    expect(shop.permitted()).toEqual([]);
    expect(shop.stored()).toBe(stored);
  });

  it("goes away when the visitor makes another choice", async () => {
    const shop = await page(false);
    await shop.saveWithOnly(["analytics", "marketing"]);
    expect(shop.permitted()).toEqual(["analytics"]);
    expect(shop.alert()).toBe(
      "Saved. This page could not check your earlier choice. Off for now: Marketing.",
    );

    shop.click('[data-oc-action="open"]');
    await settleDom();
    shop.click('dialog [data-oc-action="withdraw"]');
    await settleDom();

    expect(shop.permitted()).toEqual([]);
    expect(shop.document.querySelector(".oc-notice")).toBeNull();
  });

  it("stops naming a purpose once a later choice from the site's code turns it on", async () => {
    const shop = await page(false);
    await shop.saveWithOnly(["marketing"]);
    expect(shop.alert()).toBe(
      "Saved. This page could not check your earlier choice. Off for now: Marketing.",
    );

    await shop.client.acceptAll();
    await settleDom();

    expect(shop.permitted()).toEqual(["analytics", "marketing"]);
    expect(shop.document.querySelector(".oc-notice")).toBeNull();
  });

  it("says so in German with the German copy", async () => {
    const shop = await page(false, VANILLA_COPY_DE);

    await shop.saveWithOnly(["marketing"]);

    expect(shop.alert()).toBe(
      "Gespeichert. Diese Seite konnte Ihre frühere Auswahl nicht prüfen. Vorerst aus: Marketing.",
    );
  });

  it("shows no notice on a page that could read, where the save turns Marketing on", async () => {
    const shop = await page(true);

    await shop.saveWithOnly(["marketing"]);

    expect(shop.permitted()).toEqual(["marketing"]);
    expect(shop.document.querySelector(".oc-notice")).toBeNull();
  });
});
