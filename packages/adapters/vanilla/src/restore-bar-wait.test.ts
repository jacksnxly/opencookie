import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// A returning visitor has answered. While the page announces the stored
// choice to the site, it draws nothing for a moment, so the bar does not
// flash. The wait is short and ends by itself: an announcement that hangs or
// fails, a remount and a page without the settings button all ask as before.

const DECISION_KEY = "opencookie.consent";
// The page waits at most half a second. This leaves room for a slow machine.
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
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
const turns = async () => {
  for (let index = 0; index < 5; index += 1) await turn();
};

function open(
  stored: string | undefined,
  broadcast?: () => Promise<void>,
  options: { readonly launcher?: false } = {},
) {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML =
    options.launcher === false
      ? "<main><button data-oc-open-preferences>Cookies</button></main>"
      : "<main></main>";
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
    ...options,
    ...(broadcast === undefined ? {} : { broadcast }),
    document,
    policyDefinition: POLICY,
  });
  return {
    barShown: () => shown(".oc-bar"),
    barsSeen: () => bars,
    document,
    close: () => {
      observer.disconnect();
      started.destroy();
      window.close();
    },
    launcherShown: () => shown('[data-oc-action="open"]'),
    localStorage,
    refusalShown: () => shown('.oc-bar [data-oc-action="reject-all"]'),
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

const permitted = (page: ReturnType<typeof open>) =>
  page.started.client.getSnapshot().runtime.permittedPurposeIds;

describe("the bar while a stored choice is announced", () => {
  it("never shows when the announcement ends within the wait", async () => {
    const page = open(await storedGrant(), () =>
      wait(60).then(() => undefined),
    );
    try {
      await turns();
      expect(page.started.client.getSnapshot().pendingGrant?.phase).toBe(
        "broadcast",
      );
      expect(permitted(page)).toEqual([]);
      expect(page.barShown()).toBe(false);
      await page.started.ready;
      await turns();
      expect(permitted(page)).toEqual(["analytics"]);
      expect(page.launcherShown()).toBe(true);
      await wait(AFTER_THE_WAIT);
      expect(page.barsSeen()).toBe(0);
    } finally {
      page.close();
    }
  });

  it.each([{}, { launcher: false as const }])(
    "asks when the announcement hangs (%o)",
    async (options) => {
      const page = open(await storedGrant(), () => held().promise, options);
      try {
        await turns();
        expect(page.barShown()).toBe(false);
        await wait(AFTER_THE_WAIT);
        expect(page.refusalShown()).toBe(true);
        expect(permitted(page)).toEqual([]);
      } finally {
        page.close();
      }
    },
  );

  it("asks when the announcement fails and its correction hangs", async () => {
    let calls = 0;
    const page = open(await storedGrant(), () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("The announcement failed."))
        : held().promise;
    });
    try {
      await wait(AFTER_THE_WAIT);
      expect(calls).toBeGreaterThan(1);
      expect(page.refusalShown()).toBe(true);
      expect(permitted(page)).toEqual([]);
    } finally {
      page.close();
    }
  });

  it("asks a new visitor at once, and until the choice made here is announced", async () => {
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

  it("draws a choice made here at once on a page that has already drawn", async () => {
    let hold = false;
    const page = open(undefined, () =>
      hold ? held().promise : Promise.resolve(),
    );
    const press = (action: string) =>
      page.document
        .querySelector<HTMLElement>(`[data-oc-action="${action}"]`)
        ?.click();
    try {
      await page.started.ready;
      await turns();
      press("reject-all");
      await turns();
      expect(page.launcherShown()).toBe(true);
      hold = true;
      press("open");
      page.document
        .querySelector<HTMLInputElement>('input[name="opencookie-purpose"]')
        ?.click();
      press("save");
      await turns();
      expect(page.started.client.getSnapshot().pendingGrant?.phase).toBe(
        "broadcast",
      );
      expect(page.barShown()).toBe(true);
    } finally {
      page.close();
    }
  });

  it("asks at once when the settings are closed during the wait", async () => {
    let calls = 0;
    const page = open(
      await storedGrant(),
      () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error("The announcement failed."))
          : Promise.resolve();
      },
      { launcher: false },
    );
    try {
      await page.started.ready;
      expect(page.barShown()).toBe(false);
      page.document
        .querySelector<HTMLElement>("[data-oc-open-preferences]")
        ?.click();
      expect(page.document.querySelector("dialog[open]")).not.toBeNull();
      page.document
        .querySelector<HTMLElement>('[data-oc-action="close"]')
        ?.click();
      await turns();
      expect(page.document.querySelector("dialog[open]")).toBeNull();
      expect(page.refusalShown()).toBe(true);
    } finally {
      page.close();
    }
  });

  it("leaves open settings alone when the announcement has ended", async () => {
    const page = open(await storedGrant(), () =>
      wait(20).then(() => undefined),
    );
    const save = () =>
      page.document.querySelector('dialog[open] [data-oc-action="save"]');
    try {
      await page.started.ready;
      await turns();
      page.document
        .querySelector<HTMLElement>('[data-oc-action="open"]')
        ?.click();
      const before = save();
      expect(before).not.toBeNull();
      await wait(AFTER_THE_WAIT);
      expect(save()).toBe(before);
    } finally {
      page.close();
    }
  });

  it("asks at once, with focus, while the first choice is still unconfirmed", async () => {
    // The visitor accepted and left before the announcement ended, so the
    // page holds a staged choice and no confirmed one.
    const first = open(undefined, () => held().promise);
    await first.started.ready;
    await turns();
    void first.started.client.acceptAll();
    await turns();
    const staged = first.localStorage.getItem(DECISION_KEY) ?? undefined;
    first.close();
    expect(staged).toBeDefined();
    let calls = 0;
    const page = open(staged, () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("The announcement failed."))
        : Promise.resolve();
    });
    try {
      await page.started.ready;
      await turns();
      expect(page.started.client.getSnapshot().record).toBeUndefined();
      expect(page.barShown()).toBe(true);
      expect(page.document.activeElement?.closest(".oc-root")).not.toBeNull();
      expect(page.document.activeElement).not.toBe(page.document.body);
    } finally {
      page.close();
    }
  });
});
