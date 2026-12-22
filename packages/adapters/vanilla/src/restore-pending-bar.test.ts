// packages/adapters/vanilla/src/restore-pending-bar.test.ts
import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// A returning visitor has answered. While the page announces the stored
// choice to the site, nothing is permitted yet, but there is nothing to ask:
// the bar stays away and the settings stay reachable. A visitor who has not
// answered, or whose choice could not be announced, is still asked.

const DECISION_KEY = "opencookie.consent";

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

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
const turns = async () => {
  for (let index = 0; index < 5; index += 1) await turn();
};

function open(stored: string | undefined, broadcast?: () => Promise<void>) {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  const document = window.document as unknown as Document;
  const { localStorage } = window as unknown as { localStorage: Storage };
  if (stored !== undefined) localStorage.setItem(DECISION_KEY, stored);
  const shown = (selector: string) => document.querySelector(selector) !== null;
  let bars = 0;
  const count = () => {
    if (shown(".oc-bar")) bars += 1;
  };
  const observer = new window.MutationObserver(count);
  observer.observe(window.document, {
    childList: true,
    subtree: true,
  });
  const started = bootstrapOpenCookie({
    ...(broadcast === undefined ? {} : { broadcast }),
    document,
    policyDefinition: POLICY,
  });
  return {
    barShown: () => shown(".oc-bar"),
    barsSeen: () => bars,
    click: (action: string) => {
      const target = document.querySelector<HTMLElement>(
        `[data-oc-action="${action}"]`,
      );
      if (!target) throw new Error(`There is no ${action} control.`);
      target.click();
    },
    close: () => {
      observer.disconnect();
      started.destroy();
      window.close();
    },
    launcherShown: () => shown('[data-oc-action="open"]'),
    localStorage,
    settingsShown: () => shown("dialog[open]"),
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
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { fail, promise, release };
}

const permitted = (page: ReturnType<typeof open>) =>
  page.started.client.getSnapshot().runtime.permittedPurposeIds;

describe("the bar while a stored choice is announced", () => {
  it("never shows for a returning visitor, and permits nothing until the announcement is done", async () => {
    const announcement = held();
    const page = open(await storedGrant(), () => announcement.promise);
    try {
      await turns();
      expect(page.started.client.getSnapshot().pendingGrant?.phase).toBe(
        "broadcast",
      );
      expect(permitted(page)).toEqual([]);
      expect(page.barShown()).toBe(false);
      expect(page.launcherShown()).toBe(true);
      announcement.release();
      await page.started.ready;
      await turns();
      expect(permitted(page)).toEqual(["analytics"]);
      expect(page.barShown()).toBe(false);
      expect(page.barsSeen()).toBe(0);
    } finally {
      page.close();
    }
  });

  it("opens and closes the settings while the announcement hangs", async () => {
    const page = open(await storedGrant(), () => held().promise);
    try {
      await turns();
      page.click("open");
      await turns();
      expect(page.settingsShown()).toBe(true);
      page.click("close");
      await turns();
      expect(page.settingsShown()).toBe(false);
      expect(page.barShown()).toBe(false);
      expect(page.launcherShown()).toBe(true);
    } finally {
      page.close();
    }
  });

  it("offers withdrawing in the settings during the announcement, and it holds", async () => {
    const announcement = held();
    const page = open(await storedGrant(), () => announcement.promise);
    try {
      await turns();
      page.click("open");
      await turns();
      page.click("withdraw");
      await turns();
      announcement.release();
      await page.started.ready;
      await turns();
      expect(permitted(page)).toEqual([]);
      expect(page.started.client.getSnapshot().record?.method).toBe(
        "withdrawal",
      );
      expect(page.localStorage.getItem(DECISION_KEY)).toContain("withdrawal");
    } finally {
      page.close();
    }
  });

  it("asks again when the announcement fails", async () => {
    const announcement = held();
    const page = open(await storedGrant(), () => announcement.promise);
    try {
      await turns();
      announcement.fail(new Error("The announcement failed."));
      await page.started.ready.catch(() => undefined);
      await turns();
      expect(permitted(page)).toEqual([]);
      expect(page.barShown()).toBe(true);
    } finally {
      page.close();
    }
  });

  it("keeps asking a new visitor until the choice made here is announced", async () => {
    const announcement = held();
    const page = open(undefined, () => announcement.promise);
    try {
      await page.started.ready;
      await turns();
      expect(page.barShown()).toBe(true);
      const accepting = page.started.client.acceptAll();
      await turns();
      expect(page.started.client.getSnapshot().pendingGrant?.phase).toBe(
        "broadcast",
      );
      expect(page.barShown()).toBe(true);
      announcement.release();
      await accepting;
      await turns();
      expect(page.barShown()).toBe(false);
    } finally {
      page.close();
    }
  });
});
