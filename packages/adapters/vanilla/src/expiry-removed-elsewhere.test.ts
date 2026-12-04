import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import {
  type BootstrappedOpenCookie,
  type BootstrapOpenCookieOptions,
  bootstrapOpenCookie,
} from "./index.js";

// A tab can hold an expired decision that another page has already removed
// from the store: a page in a region the site lists as opt-out keeps it, and a
// tab whose expiry steps still run has not removed it yet. The removal changes
// nothing such a tab shows, so the tab keeps asking and does not reload.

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

type Extra = Pick<
  BootstrapOpenCookieOptions,
  "broadcast" | "globalPrivacyControl" | "regionProfile"
>;

function start(
  tab: Tab,
  clock: { now: number },
  extra: Extra = {},
): BootstrappedOpenCookie {
  return bootstrapOpenCookie({
    ...extra,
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

/** A visitor in California, a region the site lists as opt-out. */
const LISTED: Extra = {
  globalPrivacyControl: { purposeIds: ["analytics"] },
  regionProfile: {
    optOutPurposeIds: ["analytics"],
    optOutRegions: ["US"],
    region: "US-CA",
  },
};

/** The stored value of an acceptance made at the clock's time. */
async function acceptedAt(clock: { now: number }): Promise<string> {
  const tab = openTab();
  const started = start(tab, clock);
  await started.ready;
  await started.client.acceptAll();
  await settle(100);
  const stored = tab.window.localStorage.getItem(STORED_KEY);
  started.destroy();
  tab.window.close();
  if (stored === null) throw new Error("The acceptance must be stored.");
  return stored;
}

/**
 * A page with no region profile loads after the expiry and removes the
 * decision. A browser keeps one localStorage per origin and tells every other
 * tab, so the removal is applied to the open tab and announced there.
 */
async function removedElsewhere(
  open: Tab,
  stored: string,
  clock: { now: number },
): Promise<void> {
  const loading = openTab();
  loading.window.localStorage.setItem(STORED_KEY, stored);
  const loadingStarted = start(loading, clock);
  await loadingStarted.ready;
  await settle(200);
  expect(stateOf(loading, loadingStarted)).toEqual(ASKING_AGAIN);
  loadingStarted.destroy();
  loading.window.close();

  open.window.localStorage.removeItem(STORED_KEY);
  open.window.dispatchEvent(
    new open.window.StorageEvent("storage", {
      key: STORED_KEY,
      oldValue: stored,
      storageArea: open.window.localStorage,
      url: open.window.location.href,
    }),
  );
}

describe("a tab whose expired decision another page removed", () => {
  it("does not reload in a listed opt-out region, which kept it", async () => {
    const clock = { now: 1_000_000 };
    const stored = await acceptedAt(clock);

    clock.now += 2 * DURATION_MS;
    const listed = openTab();
    listed.window.localStorage.setItem(STORED_KEY, stored);
    const listedStarted = start(listed, clock, LISTED);
    await listedStarted.ready;
    await settle(200);
    expect(stateOf(listed, listedStarted)).toEqual({
      ...ASKING_AGAIN,
      stored: true,
    });

    await removedElsewhere(listed, stored, clock);
    await outlastComparison();

    expect(stateOf(listed, listedStarted)).toEqual(ASKING_AGAIN);

    listedStarted.destroy();
    listed.window.close();
  });

  it("does not reload while its own expiry's broadcast still runs", async () => {
    const clock = { now: 1_000_000 };
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const open = openTab();
    const openStarted = start(open, clock, {
      broadcast: (effect) =>
        effect.runtime.consentEvaluation.status === "expired"
          ? held
          : Promise.resolve(),
    });
    await openStarted.ready;
    await openStarted.client.acceptAll();
    await settle(100);
    const stored = open.window.localStorage.getItem(STORED_KEY);
    expect(stored).not.toBeNull();

    clock.now += 2 * DURATION_MS;
    const expiring = openStarted.client.refresh();
    await settle();
    expect(stateOf(open, openStarted)).toEqual({
      ...ASKING_AGAIN,
      stored: true,
    });

    await removedElsewhere(open, stored ?? "", clock);
    await outlastComparison();
    release();
    await expiring;
    await settle(200);

    expect(stateOf(open, openStarted)).toEqual(ASKING_AGAIN);

    openStarted.destroy();
    open.window.close();
  });
});
