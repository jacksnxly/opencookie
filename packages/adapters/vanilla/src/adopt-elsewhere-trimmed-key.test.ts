import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// The bootstrap stores its decision under the trimmed `storageKey`, so it must
// read another tab's decision under the same trimmed key. Otherwise a key such
// as "  site.consent  " leaves each tab blind to the others: a withdrawal in
// one tab would leave another tab permitting until it reloads.

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

function sharedStorage() {
  const shared = new Map<string, string>();
  return {
    shared,
    storage: {
      getItem: (key: string) => shared.get(key) ?? null,
      removeItem: (key: string) => {
        shared.delete(key);
      },
      setItem: (key: string, value: string) => {
        shared.set(key, value);
      },
    },
  };
}

function openTab() {
  const window = new Window({ url: "https://shop.example.test/" });
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: globalThis.BroadcastChannel,
  });
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  const document = window.document as unknown as Document;
  return { document, reload, window };
}

describe.each([
  ["an unspaced storageKey", "site.consent"],
  ["a storageKey with surrounding spaces", "  site.consent  "],
])("another tab's decision under %s", (_label, storageKey) => {
  it("is adopted when that tab grants", async () => {
    const { shared, storage } = sharedStorage();
    const waiting = openTab();
    const waitingStarted = bootstrapOpenCookie({
      document: waiting.document,
      storage,
      storageKey,
    });
    await waitingStarted.ready;
    const deciding = openTab();
    const decidingStarted = bootstrapOpenCookie({
      document: deciding.document,
      storage,
      storageKey,
    });
    await decidingStarted.ready;

    await decidingStarted.client.acceptAll();
    await vi.waitFor(
      () => {
        expect(waitingStarted.client.getSnapshot().record?.method).toBe(
          "accept-all",
        );
      },
      { interval: 50, timeout: 2_000 },
    );
    await settle();

    expect(waiting.reload).not.toHaveBeenCalled();
    expect(waiting.document.querySelector(".oc-bar")).toBeNull();
    expect([...shared.keys()]).toEqual(["site.consent"]);
    waitingStarted.destroy();
    decidingStarted.destroy();
    waiting.window.close();
    deciding.window.close();
  });

  it("stops this tab permitting when that tab withdraws", async () => {
    const { storage } = sharedStorage();
    const deciding = openTab();
    const decidingStarted = bootstrapOpenCookie({
      document: deciding.document,
      storage,
      storageKey,
    });
    await decidingStarted.ready;
    await decidingStarted.client.acceptAll();
    await settle();
    const other = openTab();
    const otherStarted = bootstrapOpenCookie({
      document: other.document,
      storage,
      storageKey,
    });
    await otherStarted.ready;
    await settle();
    expect(
      otherStarted.client.getSnapshot().runtime.permittedPurposeIds,
    ).toEqual(["analytics"]);

    await decidingStarted.client.withdrawConsent();
    await vi.waitFor(
      () => {
        expect(
          other.reload.mock.calls.length > 0 ||
            otherStarted.client.getSnapshot().runtime.permittedPurposeIds
              .length === 0,
        ).toBe(true);
      },
      { interval: 50, timeout: 2_000 },
    );

    otherStarted.destroy();
    decidingStarted.destroy();
    other.window.close();
    deciding.window.close();
  });
});
