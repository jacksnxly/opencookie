import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie } from "./bootstrap.js";

// A refusal is stored before its broadcast settles. A tab that is loading can
// write the older acceptance back in that time. That is the value this page
// read before the refusal, and it must still count as news.

const KEY = "opencookie.consent";
const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

function open(storage: Map<string, string>) {
  const window = new Window({ url: "https://shop.example.test/" });
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  let broadcastMs = 0;
  const started = bootstrapOpenCookie({
    broadcast: () => wait(broadcastMs),
    document: window.document as unknown as Document,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      removeItem: (key) => {
        storage.delete(key);
      },
      setItem: (key, value) => {
        storage.set(key, value);
      },
    },
  });
  return {
    close: () => {
      started.destroy();
      window.close();
    },
    reload,
    slow: (ms: number) => {
      broadcastMs = ms;
    },
    started,
    window,
  };
}

describe("an older acceptance written back while a refusal is being sent", () => {
  it.each([
    ["long after the refusal is stored", 1_500],
    ["just before the refusal has been sent", 300],
  ])("is replaced again %s", async (_name, broadcastMs) => {
    const storage = new Map<string, string>();
    const page = open(storage);
    await page.started.ready;
    await page.started.client.acceptAll();
    await wait(50);
    const accepted = storage.get(KEY) ?? "";
    page.slow(broadcastMs);
    const refusal = page.started.client.rejectAll();
    await wait(100);
    const refused = storage.get(KEY);
    expect(refused).not.toBe(accepted);
    storage.set(KEY, accepted);
    page.window.dispatchEvent(new page.window.Event("storage"));
    await refusal;
    await wait(800);

    expect(storage.get(KEY)).toBe(refused);
    expect(page.reload).not.toHaveBeenCalled();
    page.close();
  });

  it("does not reload for another key while this page's own choice is saved", async () => {
    const storage = new Map<string, string>();
    const page = open(storage);
    await page.started.ready;
    page.slow(1_200);
    const acceptance = page.started.client.acceptAll();
    await wait(100);
    page.window.dispatchEvent(new page.window.Event("storage"));
    await acceptance;
    await wait(800);

    expect(page.reload).not.toHaveBeenCalled();
    expect(page.started.client.getSnapshot().record?.method).toBe("accept-all");
    page.close();
  });
});
