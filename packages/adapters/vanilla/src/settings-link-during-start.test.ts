import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// A returning visitor's stored choice is announced to the site before it
// applies, and an announcement can hang. The site's own settings link opens
// the choices meanwhile, as the bar's own Settings button does.

const DECISION_KEY = "opencookie.consent";
// The page draws nothing for at most half a second while it announces.
const AFTER_THE_WAIT = 700;

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    {
      dataCategoryIds: ["usage-event"],
      disclosure: "Uses analytics.",
      id: "analytics",
      operationIds: ["measure"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["thirteen-months"],
    },
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
const turns = async () => {
  for (let index = 0; index < 5; index += 1) await wait(0);
};

function open(stored: string | undefined, broadcast?: () => Promise<void>) {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML =
    '<footer><a href="#privacy" data-oc-open-preferences>Cookie settings</a></footer>';
  const document = window.document as unknown as Document;
  const { localStorage } = window as unknown as { localStorage: Storage };
  if (stored !== undefined) localStorage.setItem(DECISION_KEY, stored);
  const started = bootstrapOpenCookie({
    ...(broadcast === undefined ? {} : { broadcast }),
    document,
    policyDefinition: POLICY,
  });
  const link = document.querySelector("footer a");
  if (link === null) throw new Error("The page must carry its link.");
  return {
    clickLink: () => {
      const event = new window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      link.dispatchEvent(event as unknown as MouseEvent);
      return event.defaultPrevented;
    },
    close: () => {
      started.destroy();
      window.close();
    },
    document,
    link,
    localStorage,
    permitted: () => started.client.getSnapshot().runtime.permittedPurposeIds,
    settings: () =>
      document.querySelector<HTMLDialogElement>("dialog.oc-panel[open]"),
    started,
  };
}

async function storedGrant(): Promise<string> {
  const earlier = open(undefined);
  try {
    await earlier.started.ready;
    await earlier.started.client.acceptAll();
    const raw = earlier.localStorage.getItem(DECISION_KEY);
    if (raw === null) throw new Error("The earlier visit must be stored.");
    return raw;
  } finally {
    earlier.close();
  }
}

function held() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe("a site's settings link while a stored choice is announced", () => {
  it.each([
    ["once the bar shows", AFTER_THE_WAIT],
    ["before the page has drawn anything", 0],
  ])("opens the choices %s", async (_name, delay) => {
    const page = open(await storedGrant(), () => held().promise);
    try {
      await turns();
      await wait(delay);
      expect(page.started.client.getSnapshot().pendingGrant?.phase).toBe(
        "broadcast",
      );
      expect(page.document.querySelector(".oc-bar") !== null).toBe(delay > 0);

      expect(page.clickLink()).toBe(true);
      await turns();

      expect(page.settings()).not.toBeNull();
      expect(page.permitted()).toEqual([]);

      page
        .settings()
        ?.querySelector<HTMLElement>('[data-oc-action="close"]')
        ?.click();
      await turns();
      expect(page.settings()).toBeNull();
      expect(page.document.activeElement).toBe(page.link);
    } finally {
      page.close();
    }
  });

  it("shows the bar again after a save that changes nothing", async () => {
    const page = open(await storedGrant(), () => held().promise);
    try {
      await turns();
      page.clickLink();
      await turns();
      page
        .settings()
        ?.querySelector<HTMLElement>('[data-oc-action="save"]')
        ?.click();
      await turns();

      expect(page.settings()).toBeNull();
      expect(page.document.querySelector(".oc-bar")).not.toBeNull();
      expect(page.document.activeElement).toBe(page.link);
    } finally {
      page.close();
    }
  });

  it("keeps the choices open when the announcement ends", async () => {
    const announcement = held();
    const page = open(await storedGrant(), () => announcement.promise);
    try {
      await turns();
      page.clickLink();
      await turns();

      announcement.release();
      await page.started.ready;
      await turns();

      expect(page.permitted()).toEqual(["analytics"]);
      expect(page.settings()).not.toBeNull();
    } finally {
      page.close();
    }
  });

  it("is left to the page until the stored choice is read", async () => {
    const page = open(await storedGrant());
    try {
      expect(page.clickLink()).toBe(false);
      await page.started.ready;
      await turns();
      expect(page.settings()).toBeNull();
      expect(page.clickLink()).toBe(true);
      await turns();
      expect(page.settings()).not.toBeNull();
    } finally {
      page.close();
    }
  });
});
