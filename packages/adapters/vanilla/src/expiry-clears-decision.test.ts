import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { type BootstrappedOpenCookie, bootstrapOpenCookie } from "./index.js";

// An expired decision leaves the store. A tab compares the store with what it
// last read when the visitor comes back to it, or when another tab writes, and
// reloads when it cannot take what changed. Removing a decision that already
// expired in the tab changes nothing there, so the tab shows the banner again
// and does not reload.

const STORED_KEY = "opencookie.consent";
const DURATION_MS = 10_000;

function settle(ms = 50): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Longer than the 500 ms a comparison waits for storage to settle. */
function outlastComparison(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 700));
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

function start(tab: Tab, clock: { now: number }): BootstrappedOpenCookie {
  return bootstrapOpenCookie({
    consentDurationMs: DURATION_MS,
    document: tab.document,
    now: () => clock.now,
  });
}

function stateOf(tab: Tab, started: BootstrappedOpenCookie) {
  const { runtime } = started.client.getSnapshot();
  return {
    bar: tab.document.querySelector(".oc-bar") !== null,
    permitted: runtime.permittedPurposeIds,
    reloads: tab.reload.mock.calls.length,
    status: runtime.consentEvaluation.status,
    stored: tab.window.localStorage.getItem(STORED_KEY) !== null,
  };
}

const ASKING_AGAIN = {
  bar: true,
  permitted: [],
  reloads: 0,
  status: "expired",
  stored: false,
};

describe("a decision that expired and left the store", () => {
  it("does not reload the tab it expired in when the visitor comes back", async () => {
    const clock = { now: 1_000_000 };
    const tab = openTab();
    const started = start(tab, clock);
    await started.ready;
    await started.client.acceptAll();
    await settle(100);
    expect(stateOf(tab, started)).toMatchObject({
      bar: false,
      permitted: ["analytics"],
      stored: true,
    });

    clock.now += 2 * DURATION_MS;
    await started.client.refresh();
    await settle(200);
    tab.document.dispatchEvent(
      new tab.window.Event("visibilitychange") as unknown as Event,
    );
    await outlastComparison();

    expect(stateOf(tab, started)).toEqual(ASKING_AGAIN);

    started.destroy();
    tab.window.close();
  });

  it("does not reload an open tab when a tab loaded after the expiry removes it first", async () => {
    const clock = { now: 1_000_000 };
    const open = openTab();
    const openStarted = start(open, clock);
    await openStarted.ready;
    await openStarted.client.acceptAll();
    await settle(100);
    const stored = open.window.localStorage.getItem(STORED_KEY);
    expect(stored).not.toBeNull();

    clock.now += 2 * DURATION_MS;
    const loading = openTab();
    loading.window.localStorage.setItem(STORED_KEY, stored ?? "");
    const loadingStarted = start(loading, clock);
    await loadingStarted.ready;
    await settle(200);
    expect(stateOf(loading, loadingStarted)).toEqual(ASKING_AGAIN);

    // A browser keeps one localStorage per origin and tells every other tab.
    open.window.localStorage.removeItem(STORED_KEY);
    open.window.dispatchEvent(
      new open.window.StorageEvent("storage", {
        key: STORED_KEY,
        oldValue: stored ?? "",
        storageArea: open.window.localStorage,
        url: open.window.location.href,
      }),
    );
    // The open tab's own expiry runs before its comparison, which waits for
    // storage to settle.
    await openStarted.client.refresh();
    await outlastComparison();

    expect(stateOf(open, openStarted)).toEqual(ASKING_AGAIN);

    openStarted.destroy();
    loadingStarted.destroy();
    open.window.close();
    loading.window.close();
  });

  it("does not reload the tab it expired in when the expiry's broadcast failed", async () => {
    const clock = { now: 1_000_000 };
    const tab = openTab();
    const failure = new Error("The consent signal endpoint is unreachable.");
    const started = bootstrapOpenCookie({
      broadcast: (effect) =>
        effect.runtime.consentEvaluation.status === "expired"
          ? Promise.reject(failure)
          : Promise.resolve(),
      consentDurationMs: DURATION_MS,
      document: tab.document,
      now: () => clock.now,
    });
    await started.ready;
    await started.client.acceptAll();
    await settle(100);
    expect(stateOf(tab, started)).toMatchObject({
      bar: false,
      permitted: ["analytics"],
      stored: true,
    });

    clock.now += 2 * DURATION_MS;
    await expect(started.client.refresh()).rejects.toBe(failure);
    await settle(200);
    tab.document.dispatchEvent(
      new tab.window.Event("visibilitychange") as unknown as Event,
    );
    await outlastComparison();

    expect(stateOf(tab, started)).toEqual(ASKING_AGAIN);

    started.destroy();
    tab.window.close();
  });
});
