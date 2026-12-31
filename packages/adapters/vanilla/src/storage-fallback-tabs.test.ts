import { describe, expect, it, vi } from "vitest";

import {
  active,
  earlierChoice,
  ENTRIES,
  type Entry,
  FALLBACK,
  openPage,
  site,
  start,
} from "./storage-fallback.test-helpers.js";

const RETURNS = [
  "BroadcastChannel",
  "visibilitychange",
  "persisted pageshow",
] as const;
type Signal = (typeof RETURNS)[number];

async function refusalReachesOpenTab(
  entry: Entry,
  signal: Signal,
  cookie = false,
) {
  const shared = site();
  const tabOptions = { broadcast: signal === "BroadcastChannel" };
  const waiting = openPage(shared, tabOptions);
  const choosing = openPage(shared, tabOptions);
  const options = { cookie, listed: true };
  const first = await start(entry, waiting, shared, options);
  const second = await start(entry, choosing, shared, options);
  expect(active(waiting)).toEqual(["analytics-script"]);
  expect(first.client.getSnapshot().record).toBeUndefined();
  shared.browser.full = true;

  if (cookie || signal === "BroadcastChannel") {
    await second.client.rejectAll();
  } else {
    // Model a cookie already changed elsewhere so these paths exercise the
    // returning tab's read even when the fallback writer is absent.
    const refusal = await earlierChoice(entry, "rejectAll");
    shared.cookies.set(FALLBACK, encodeURIComponent(refusal));
  }
  if (signal === "visibilitychange") {
    Object.defineProperty(waiting.document, "visibilityState", {
      value: "visible",
    });
    waiting.document.dispatchEvent(
      new waiting.window.Event("visibilitychange") as unknown as Event,
    );
  } else if (signal === "persisted pageshow") {
    const event = new waiting.window.Event("pageshow");
    Object.defineProperty(event, "persisted", { value: true });
    waiting.window.dispatchEvent(event);
  }

  await vi.waitFor(
    () => {
      expect(first.client.getSnapshot().record?.method).toBe("reject-all");
    },
    { timeout: 1_500 },
  );
  expect(first.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  await vi.waitFor(() => {
    expect(waiting.reload).toHaveBeenCalledTimes(1);
  });
}

describe.each(ENTRIES)("%s with two open tabs", (entry) => {
  it.each(RETURNS)(
    "learns of a fallback refusal through %s",
    async (signal) => {
      await refusalReachesOpenTab(entry, signal);
    },
  );
});

it.each(RETURNS)(
  "learns of an explicit cookie-storage refusal through %s",
  async (signal) => {
    await refusalReachesOpenTab("drop-in", signal, true);
  },
);
