import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// A choice is stored in two steps: staged, then activated once its broadcast
// has settled. Another open tab that reads the store in between keeps what it
// has and takes the choice over once it is stored. It does not reload.

const KEY = "opencookie.consent";

function open(storage: Map<string, string>, broadcastMs = 0) {
  const window = new Window({ url: "https://shop.example.test/" });
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: globalThis.BroadcastChannel,
  });
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  const written: string[] = [];
  const started = bootstrapOpenCookie({
    broadcast: () => wait(broadcastMs),
    document: window.document as unknown as Document,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      removeItem: (key) => {
        storage.delete(key);
      },
      setItem: (key, value) => {
        written.push(value);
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
    started,
    window,
    written,
  };
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

// What an Accept all writes: the staged state, then the stored decision.
async function acceptedElsewhere() {
  const page = open(new Map());
  await page.started.ready;
  await page.started.client.acceptAll();
  const staged = page.written.find((value) => value.includes("pendingGrant"));
  const stored = page.written.at(-1);
  page.close();
  if (staged === undefined || stored === undefined || staged === stored) {
    throw new Error("Accept all must write a staged and a stored state.");
  }
  return { staged, stored };
}

describe("another tab's choice that is still being saved", () => {
  it.each(["storage", "channel"] as const)(
    "does not reload this tab when a %s event shows it, and is adopted once stored",
    async (route) => {
      const { staged, stored } = await acceptedElsewhere();
      const storage = new Map<string, string>();
      const page = open(storage);
      await page.started.ready;
      await wait(50);
      const tell = () => {
        if (route === "storage") {
          page.window.dispatchEvent(new page.window.Event("storage"));
          return;
        }
        const channel = new BroadcastChannel("opencookie-decision");
        channel.postMessage("another-tab:1");
        channel.close();
      };

      storage.set(KEY, staged);
      tell();
      await wait(800);
      expect(page.reload).not.toHaveBeenCalled();
      expect(
        page.started.client.getSnapshot().runtime.permittedPurposeIds,
      ).toEqual([]);

      storage.set(KEY, stored);
      tell();
      await vi.waitFor(
        () => {
          expect(page.started.client.getSnapshot().record?.method).toBe(
            "accept-all",
          );
        },
        { interval: 50, timeout: 3_000 },
      );
      expect(page.reload).not.toHaveBeenCalled();
      page.close();
    },
  );

  it("is adopted once stored when only the first of the two writes sends an event", async () => {
    const { staged, stored } = await acceptedElsewhere();
    const storage = new Map<string, string>();
    const page = open(storage);
    await page.started.ready;
    await wait(50);

    storage.set(KEY, staged);
    page.window.dispatchEvent(new page.window.Event("storage"));
    await wait(1_200);
    storage.set(KEY, stored);
    await vi.waitFor(
      () => {
        expect(page.started.client.getSnapshot().record?.method).toBe(
          "accept-all",
        );
      },
      { interval: 50, timeout: 3_000 },
    );
    expect(page.reload).not.toHaveBeenCalled();
    page.close();
  });

  it("does not interrupt a refusal made here while it looks again", async () => {
    const { staged } = await acceptedElsewhere();
    const storage = new Map<string, string>();
    const page = open(storage, 1_500);
    await page.started.ready;
    await wait(50);
    storage.set(KEY, staged);
    page.window.dispatchEvent(new page.window.Event("storage"));
    await wait(700);

    const refused = page.started.client.rejectAll();
    await wait(1_200);
    expect(page.reload).not.toHaveBeenCalled();
    await refused;
    await wait(1_000);
    expect(page.reload).not.toHaveBeenCalled();
    expect(page.started.client.getSnapshot().record?.method).toBe("reject-all");
    expect(storage.get(KEY)).not.toContain("pendingGrant");
    page.close();
  });
});
