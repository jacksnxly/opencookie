import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import {
  type BootstrappedOpenCookie,
  bootstrapOpenCookie,
  bootstrapOpenCookieFromHead,
} from "./index.js";

// Most sites give the bootstrap neither a store nor a storage: it keeps its
// decision in the page's own localStorage under the trimmed `storageKey`. A
// tab learns of another tab's decision from the browser's storage event, or by
// comparing again when it becomes visible, so it must read under the trimmed
// key too. Otherwise a tab whose key has whitespace around it never adopts
// another tab's grant, and keeps permitting after a withdrawal there.

/** The store's key: the given storageKey without the whitespace around it. */
const STORED_KEY = "site.consent";

const UNDECIDED = {
  bar: true,
  launcher: false,
  method: undefined,
  permitted: [],
  reloads: 0,
};

const GRANTED = {
  bar: false,
  launcher: true,
  method: "accept-all",
  permitted: ["analytics"],
  reloads: 0,
  stored: [STORED_KEY],
};

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

/** Longer than the 500 ms a comparison waits for storage to settle. */
function outlastComparison(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 600));
}

// A tab with its own localStorage and no BroadcastChannel, so another tab's
// decision reaches it only through storage.
function openTab() {
  const window = new Window({ url: "https://shop.example.test/" });
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: undefined,
  });
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  const document = window.document as unknown as Document;
  return { document, reload, window };
}

type Tab = ReturnType<typeof openTab>;

// As bootstrap-from-head.test.ts sets it up: the parser is still in <head>,
// so the page has no body and its readyState is "loading".
function parsingHead() {
  const tab = openTab();
  tab.document.body.remove();
  let readyState: DocumentReadyState = "loading";
  Object.defineProperty(tab.document, "readyState", {
    configurable: true,
    get: () => readyState,
  });
  const finishParsing = () => {
    tab.document.documentElement.append(tab.document.createElement("body"));
    readyState = "interactive";
    tab.document.dispatchEvent(
      new tab.window.Event("DOMContentLoaded") as unknown as Event,
    );
  };
  return { ...tab, finishParsing };
}

function storedKeys(tab: Tab): string[] {
  const keys: string[] = [];
  for (let index = 0; index < tab.window.localStorage.length; index += 1) {
    const key = tab.window.localStorage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

function stateOf(tab: Tab, started: BootstrappedOpenCookie) {
  const { record, runtime } = started.client.getSnapshot();
  return {
    bar: tab.document.querySelector(".oc-bar") !== null,
    launcher: tab.document.querySelector('[data-oc-action="open"]') !== null,
    method: record?.method,
    permitted: runtime.permittedPurposeIds,
    reloads: tab.reload.mock.calls.length,
    stored: storedKeys(tab),
  };
}

interface StorageChange {
  readonly newValue: string | null;
  readonly oldValue: string | null;
}

// A browser keeps one localStorage per origin. Each happy-dom window has its
// own, so what the deciding tab stored is carried across, or removed if it
// removed it.
function shareStoredDecision(from: Tab, to: Tab): StorageChange {
  const newValue = from.window.localStorage.getItem(STORED_KEY);
  const oldValue = to.window.localStorage.getItem(STORED_KEY);
  if (newValue === null) to.window.localStorage.removeItem(STORED_KEY);
  else to.window.localStorage.setItem(STORED_KEY, newValue);
  return { newValue, oldValue };
}

// The event a browser fires in every other tab of the origin after a write.
function fireStorageEvent(tab: Tab, change: StorageChange): void {
  tab.window.dispatchEvent(
    new tab.window.StorageEvent("storage", {
      key: STORED_KEY,
      ...(change.newValue === null ? {} : { newValue: change.newValue }),
      ...(change.oldValue === null ? {} : { oldValue: change.oldValue }),
      storageArea: tab.window.localStorage,
      url: tab.window.location.href,
    }),
  );
}

/** The decision a tab holds, as its mount identifies it. */
function decisionOf(started: BootstrappedOpenCookie): string | undefined {
  const { record } = started.client.getSnapshot();
  return record === undefined
    ? undefined
    : `${record.recordId}:${String(record.revision)}`;
}

// The other tab grants, its write lands in this tab's storage, and only the
// storage event tells this tab, which then adopts the grant in place.
async function expectGrantAdoptedOnStorageEvent(
  waiting: Tab,
  waitingStarted: BootstrappedOpenCookie,
  deciding: Tab,
  decidingStarted: BootstrappedOpenCookie,
): Promise<void> {
  expect(stateOf(waiting, waitingStarted)).toEqual({
    ...UNDECIDED,
    stored: [],
  });

  await decidingStarted.client.acceptAll();
  await settle();
  expect(storedKeys(deciding)).toEqual([STORED_KEY]);
  const change = shareStoredDecision(deciding, waiting);
  await outlastComparison();
  expect(stateOf(waiting, waitingStarted)).toEqual({
    ...UNDECIDED,
    stored: [STORED_KEY],
  });

  fireStorageEvent(waiting, change);
  await vi.waitFor(
    () => {
      expect(waitingStarted.client.getSnapshot().record?.method).toBe(
        "accept-all",
      );
    },
    { interval: 50, timeout: 2_000 },
  );
  await settle();

  expect(stateOf(waiting, waitingStarted)).toEqual(GRANTED);
  expect(decisionOf(waitingStarted)).toBe(decisionOf(decidingStarted));
}

describe.each([
  ["an unspaced storageKey", "site.consent"],
  ["a storageKey with spaces around it", "  site.consent  "],
  ["a storageKey with a tab and a newline around it", "\tsite.consent\n"],
])("the default store under %s", (_label, storageKey) => {
  it("a grant in another tab is adopted on a storage event", async () => {
    const waiting = openTab();
    const waitingStarted = bootstrapOpenCookie({
      document: waiting.document,
      storageKey,
    });
    await waitingStarted.ready;
    const deciding = openTab();
    const decidingStarted = bootstrapOpenCookie({
      document: deciding.document,
      storageKey,
    });
    await decidingStarted.ready;

    await expectGrantAdoptedOnStorageEvent(
      waiting,
      waitingStarted,
      deciding,
      decidingStarted,
    );

    waitingStarted.destroy();
    decidingStarted.destroy();
    waiting.window.close();
    deciding.window.close();
  });

  it("a withdrawal in another tab stops this tab permitting on a storage event", async () => {
    const deciding = openTab();
    const decidingStarted = bootstrapOpenCookie({
      document: deciding.document,
      storageKey,
    });
    await decidingStarted.ready;
    await decidingStarted.client.acceptAll();
    await settle();
    expect(storedKeys(deciding)).toEqual([STORED_KEY]);
    // This tab opens once the grant is stored, so both tabs permit.
    const waiting = openTab();
    shareStoredDecision(deciding, waiting);
    const waitingStarted = bootstrapOpenCookie({
      document: waiting.document,
      storageKey,
    });
    await waitingStarted.ready;
    await settle();
    expect(stateOf(waiting, waitingStarted)).toEqual(GRANTED);

    await decidingStarted.client.withdrawConsent();
    await settle();
    fireStorageEvent(waiting, shareStoredDecision(deciding, waiting));
    await vi.waitFor(
      () => {
        expect(
          waitingStarted.client.getSnapshot().runtime.permittedPurposeIds,
        ).toEqual([]);
      },
      { interval: 50, timeout: 2_000 },
    );
    await settle();

    expect(stateOf(waiting, waitingStarted)).toEqual({
      bar: false,
      launcher: true,
      method: "withdrawal",
      permitted: [],
      reloads: 0,
      stored: [STORED_KEY],
    });
    expect(decisionOf(waitingStarted)).toBe(decisionOf(decidingStarted));

    waitingStarted.destroy();
    decidingStarted.destroy();
    waiting.window.close();
    deciding.window.close();
  });
});

describe("a padded storageKey on the default store", () => {
  const storageKey = "  site.consent  ";

  it("a grant in another tab is adopted when this tab becomes visible", async () => {
    const waiting = openTab();
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(waiting.document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    const waitingStarted = bootstrapOpenCookie({
      document: waiting.document,
      storageKey,
    });
    await waitingStarted.ready;
    // The visitor leaves this tab for another tab of the site.
    visibility = "hidden";
    waiting.document.dispatchEvent(
      new waiting.window.Event("visibilitychange") as unknown as Event,
    );
    const deciding = openTab();
    const decidingStarted = bootstrapOpenCookie({
      document: deciding.document,
      storageKey,
    });
    await decidingStarted.ready;

    await decidingStarted.client.acceptAll();
    await settle();
    expect(storedKeys(deciding)).toEqual([STORED_KEY]);
    // No storage event reaches this tab.
    shareStoredDecision(deciding, waiting);
    await outlastComparison();
    expect(stateOf(waiting, waitingStarted)).toEqual({
      ...UNDECIDED,
      stored: [STORED_KEY],
    });

    // The visitor comes back.
    visibility = "visible";
    waiting.document.dispatchEvent(
      new waiting.window.Event("visibilitychange") as unknown as Event,
    );
    await vi.waitFor(
      () => {
        expect(waitingStarted.client.getSnapshot().record?.method).toBe(
          "accept-all",
        );
      },
      { interval: 50, timeout: 2_000 },
    );
    await settle();

    expect(stateOf(waiting, waitingStarted)).toEqual(GRANTED);
    expect(decisionOf(waitingStarted)).toBe(decisionOf(decidingStarted));

    waitingStarted.destroy();
    decidingStarted.destroy();
    waiting.window.close();
    deciding.window.close();
  });

  it("bootstrapOpenCookieFromHead adopts another tab's grant under a padded key", async () => {
    const waiting = parsingHead();
    const waitingStarting = bootstrapOpenCookieFromHead({
      document: waiting.document,
      storageKey,
    });
    waiting.finishParsing();
    const waitingStarted = await waitingStarting;
    await waitingStarted.ready;
    const deciding = parsingHead();
    const decidingStarting = bootstrapOpenCookieFromHead({
      document: deciding.document,
      storageKey,
    });
    deciding.finishParsing();
    const decidingStarted = await decidingStarting;
    await decidingStarted.ready;

    await expectGrantAdoptedOnStorageEvent(
      waiting,
      waitingStarted,
      deciding,
      decidingStarted,
    );

    waitingStarted.destroy();
    decidingStarted.destroy();
    waiting.window.close();
    deciding.window.close();
  });
});
