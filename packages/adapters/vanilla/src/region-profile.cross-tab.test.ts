import type {
  PolicyDefinition,
  RegionProfileOptions,
  StorageLike,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  type BootstrapOpenCookieOptions,
  type BootstrappedOpenCookie,
} from "./index.js";

// Open tabs of one site under a region profile (owner's rule, 2026-12-01).
// The default is never stored, so each tab applies its own and tells the
// others nothing. A decision stored in one tab still reaches the others as
// today: a tab under the default adopts a stored reject-all as any tab adopts
// a decision made elsewhere.

const NOW = 1_700_000_000_000;

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    {
      dataCategoryIds: ["usage-event"],
      disclosure: "Measures how the site is used.",
      id: "analytics",
      label: "Analytics",
      operationIds: ["measure"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["thirteen-months"],
    },
    {
      dataCategoryIds: ["usage-event"],
      disclosure: "Shows advertising.",
      id: "advertising",
      label: "Advertising",
      operationIds: ["measure"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["thirteen-months"],
    },
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

/** Analytics runs in the United States until the visitor objects. */
const PROFILE: RegionProfileOptions = {
  optOutPurposeIds: ["analytics"],
  optOutRegions: ["US"],
  region: "US-CA",
};

const SCRIPTS = [
  '<script type="text/plain" data-src="https://metrics.example.test/m.js"',
  ' data-oc-resource="analytics-script" data-oc-category="analytics"></script>',
  '<script type="text/plain" data-src="https://ads.example.test/a.js"',
  ' data-oc-resource="advertising-script" data-oc-category="advertising"></script>',
].join("");

/** Longer than the storage watch's settle delay and its first checks. */
const WATCH_MS = 700;

const settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

/** The origin's Web Storage, which every tab of the visit shares. */
function sharedStorage() {
  const entries = new Map<string, string>();
  const writes: string[] = [];
  const storage: StorageLike = {
    getItem: (key) => entries.get(key) ?? null,
    removeItem: (key) => {
      writes.push(`remove:${key}`);
      entries.delete(key);
    },
    setItem: (key, value) => {
      writes.push(`write:${key}`);
      entries.set(key, value);
    },
  };
  return { entries, storage, writes };
}

type Shared = ReturnType<typeof sharedStorage>;

interface Tab {
  readonly document: Document;
  readonly reload: ReturnType<typeof vi.fn>;
  readonly started: BootstrappedOpenCookie;
}

/** One tab of the site, whose BroadcastChannel reaches the other tabs. */
async function openTab(
  name: string,
  shared: Shared,
  regionProfile?: RegionProfileOptions,
): Promise<Tab> {
  const window = new Window({ url: "https://shop.example.test/" });
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: globalThis.BroadcastChannel,
  });
  window.document.body.innerHTML = SCRIPTS;
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  const document = window.document as unknown as Document;
  let sequence = 0;
  const options: BootstrapOpenCookieOptions = {
    document,
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => NOW,
    policyDefinition: POLICY,
    storage: shared.storage,
  };
  const started =
    regionProfile === undefined
      ? bootstrapOpenCookie(options)
      : bootstrapOpenCookie({
          ...options,
          // The profile requires Global Privacy Control for its purposes.
          // Wiring it is not sending the signal.
          globalPrivacyControl: { purposeIds: regionProfile.optOutPurposeIds },
          regionProfile,
        });
  cleanups.push(() => {
    started.destroy();
    window.close();
  });
  await started.ready;
  await settle();
  return { document, reload, started };
}

/** The declared resources this tab runs now. */
function active(tab: Tab): string[] {
  return [
    ...tab.document.querySelectorAll<HTMLScriptElement>(
      "script[data-oc-active-resource]",
    ),
  ]
    .map((script) => script.dataset["ocActiveResource"] ?? "")
    .sort();
}

function analyticsAccess(tab: Tab): string {
  const resource = tab.started.client
    .getSnapshot()
    .runtime.effectiveAccess.resources.find(
      ({ resourceId }) => resourceId === "analytics-script",
    );
  return resource?.access === "allowed"
    ? `allowed:${resource.basis}`
    : `blocked`;
}

/** What tab A shows once tab B's reject-all reached it. */
async function afterRejectAllElsewhere(regionProfile?: RegionProfileOptions) {
  const shared = sharedStorage();
  const tabA = await openTab("a", shared, regionProfile);
  if (regionProfile === undefined) {
    // Today's tab with a stored explicit grant of what the default runs,
    // whose script started.
    await tabA.started.client.savePreferences(["analytics"]);
    await settle();
  }
  const before = {
    access: analyticsAccess(tabA),
    active: active(tabA),
    record: tabA.started.client.getSnapshot().record?.method,
  };
  const tabB = await openTab("b", shared, regionProfile);

  await tabB.started.client.rejectAll();
  await vi.waitFor(
    () => {
      expect(tabA.started.client.getSnapshot().record?.method).toBe(
        "reject-all",
      );
    },
    { interval: 50, timeout: 3_000 },
  );
  await settle(WATCH_MS);

  return {
    after: {
      access: analyticsAccess(tabA),
      bar: tabA.document.querySelector(".oc-bar") !== null,
      record: tabA.started.client.getSnapshot().record?.method,
      reloads: tabA.reload.mock.calls.length,
    },
    before,
  };
}

describe("open tabs under a region profile", () => {
  // Behaviour 9.
  it("lets a second tab in the same region apply its own default and adopt nothing from the first, and neither reloads", async () => {
    const shared = sharedStorage();
    const tabA = await openTab("a", shared, PROFILE);

    const tabB = await openTab("b", shared, PROFILE);
    await settle(WATCH_MS);

    for (const tab of [tabA, tabB]) {
      expect(active(tab)).toEqual(["analytics-script"]);
      expect(analyticsAccess(tab)).toBe("allowed:opt-out-region");
      expect(tab.started.client.getSnapshot().record).toBeUndefined();
      expect(tab.document.querySelector(".oc-bar")).toBeNull();
      expect(tab.reload).not.toHaveBeenCalled();
    }
    // Nothing was written, so no tab had anything to adopt.
    expect(shared.writes).toEqual([]);
    expect(shared.entries.size).toBe(0);
  });

  it("ends tab A's default when tab B, also under the default, stores a reject-all, as tab A adopts a decision made elsewhere today", async () => {
    const control = await afterRejectAllElsewhere();
    const listed = await afterRejectAllElsewhere(PROFILE);

    expect(control.before).toEqual({
      access: "allowed:explicit-consent",
      active: ["analytics-script"],
      record: "granular",
    });
    expect(listed.before).toEqual({
      access: "allowed:opt-out-region",
      active: ["analytics-script"],
      record: undefined,
    });
    expect(listed.after).toEqual(control.after);
    expect(listed.after).toMatchObject({
      access: "blocked",
      bar: false,
      record: "reject-all",
    });
  });
});
