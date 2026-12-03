import type {
  PolicyDefinition,
  RegionProfileOptions,
  StorageLike,
} from "@opencookie-dev/core";
import {
  resolveGpcRestrictions,
  resolveGpcSignal,
} from "@opencookie-dev/core/domain";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  bootstrapOpenCookieFromHead,
  OPENCOOKIE_CHANGE_EVENT,
  type BootstrapOpenCookieOptions,
  type BootstrappedOpenCookie,
  type OpenCookieChangeDetail,
  type VanillaGoogleConsentModeOptions,
} from "./index.js";

// Privacy signals under a region profile (owner's rule, 2026-12-01). Global
// Privacy Control only restricts: a purpose it restricts never runs on the
// opt-out-region default and is never announced permitted (invariant 5).
// Consent Mode keeps its denied default first; the default's grant is one
// update after the stored decision is read, never under GPC for its purpose
// (invariant 7). Core decides both; the bootstraps wire them as today.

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

const DENIED = {
  ad_personalization: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  analytics_storage: "denied",
} as const;

/** Each Consent Mode signal mapped to the analytics or the advertising script. */
const RESOURCE_MAPPING: Partial<VanillaGoogleConsentModeOptions> = {
  mapping: {
    adPersonalizationResourceIds: ["advertising-script"],
    adStorageResourceIds: ["advertising-script"],
    adUserDataResourceIds: ["advertising-script"],
    analyticsStorageResourceIds: ["analytics-script"],
  },
};

/** The same signals mapped to the purposes. */
const PURPOSE_MAPPING: Partial<VanillaGoogleConsentModeOptions> = {
  purposeMapping: {
    adPersonalizationPurposeIds: ["advertising"],
    adStoragePurposeIds: ["advertising"],
    adUserDataPurposeIds: ["advertising"],
    analyticsStoragePurposeIds: ["analytics"],
  },
};

const ENTRIES = ["bootstrapOpenCookie", "bootstrapOpenCookieFromHead"] as const;
type Entry = (typeof ENTRIES)[number];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

interface Page {
  readonly document: Document;
  /** Each opencookie:change detail, in order. */
  readonly events: OpenCookieChangeDetail[];
  /** Consent Mode commands and storage calls, in the order they happened. */
  readonly timeline: string[];
  readonly window: Window;
}

/** A page whose browser sends Global Privacy Control when `gpc` is true. */
function openPage(gpc?: boolean): Page {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = SCRIPTS;
  if (gpc !== undefined) {
    Object.defineProperty(window.navigator, "globalPrivacyControl", {
      configurable: true,
      value: gpc,
    });
  }
  const document = window.document as unknown as Document;
  const events: OpenCookieChangeDetail[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  });
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  cleanups.push(() => {
    window.close();
  });
  return { document, events, timeline: [], window };
}

/** Web Storage kept in memory that logs each call on the page's timeline. */
function timelineStorage(page: Page): StorageLike {
  const entries = new Map<string, string>();
  return {
    getItem: (key) => {
      page.timeline.push("storage:read");
      return entries.get(key) ?? null;
    },
    removeItem: (key) => {
      page.timeline.push("storage:remove");
      entries.delete(key);
    },
    setItem: (key, value) => {
      page.timeline.push("storage:write");
      entries.set(key, value);
    },
  };
}

/** Consent Mode whose command records each call. */
function consentMode(
  page: Page,
  calls: unknown[][],
  mapping: Partial<VanillaGoogleConsentModeOptions>,
): VanillaGoogleConsentModeOptions {
  return {
    command: (...call: unknown[]) => {
      calls.push(call);
      page.timeline.push(`consent:${String(call[1])}`);
    },
    mode: "basic",
    ...mapping,
  };
}

/** The entry on the page with the profile. */
async function start(
  entry: Entry,
  page: Page,
  options: BootstrapOpenCookieOptions,
): Promise<BootstrappedOpenCookie> {
  const base: BootstrapOpenCookieOptions = {
    document: page.document,
    now: () => NOW,
    policyDefinition: POLICY,
    storage: timelineStorage(page),
    // The profile requires Global Privacy Control for its purposes. Wiring
    // it is not sending the signal; a test that brings its own keeps it.
    ...(options.privacyRestrictions === undefined
      ? { globalPrivacyControl: { purposeIds: PROFILE.optOutPurposeIds } }
      : {}),
    ...options,
  };
  const started =
    entry === "bootstrapOpenCookie"
      ? bootstrapOpenCookie({ ...base, regionProfile: PROFILE })
      : await bootstrapOpenCookieFromHead({ ...base, regionProfile: PROFILE });
  cleanups.push(() => {
    started.destroy();
  });
  await started.ready;
  await settle();
  return started;
}

/** The declared resources this page runs now. */
function active(page: Page): string[] {
  return [
    ...page.document.querySelectorAll<HTMLScriptElement>(
      "script[data-oc-active-resource]",
    ),
  ]
    .map((script) => script.dataset["ocActiveResource"] ?? "")
    .sort();
}

function accessOf(started: BootstrappedOpenCookie, resourceId: string) {
  const resource = started.client
    .getSnapshot()
    .runtime.effectiveAccess.resources.find(
      (candidate) => candidate.resourceId === resourceId,
    );
  return resource?.access === "allowed"
    ? { access: resource.access, basis: resource.basis }
    : { access: resource?.access, blockReasons: resource?.blockReasons };
}

describe("privacy signals under a region profile", () => {
  // Behaviour 6 (invariant 5).
  describe("Global Privacy Control", () => {
    it("keeps analytics blocked, and announces nothing permitted, while the browser sends the signal for analytics", async () => {
      const page = openPage(true);

      const started = await start("bootstrapOpenCookie", page, {
        globalPrivacyControl: { purposeIds: ["analytics"] },
      });

      expect(active(page)).toEqual([]);
      expect(accessOf(started, "analytics-script")).toEqual({
        access: "blocked",
        blockReasons: expect.arrayContaining(["privacy-signal"]) as unknown,
      });
      expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
      expect(page.events.length).toBeGreaterThan(0);
      expect(page.events.flatMap((event) => event.permitted)).toEqual([]);
    });

    it("stops the default when the visitor sends GPC", async () => {
      const page = openPage(true);

      await start("bootstrapOpenCookie", page, {
        globalPrivacyControl: { purposeIds: ["analytics"] },
      });

      expect(active(page)).toEqual([]);
      expect(page.document.querySelector(".oc-bar")).toBeNull();
      expect(page.timeline).not.toContain("storage:write");
    });

    it("lets the signal restrict only the purposes it names: advertising restricted leaves analytics on the default", async () => {
      const page = openPage(true);

      // The profile requires GPC for analytics, so a signal that restricts
      // only advertising is one the site resolved itself.
      const navigationId = "https://shop.example.test/";
      const started = await start("bootstrapOpenCookie", page, {
        privacyRestrictions: resolveGpcRestrictions({
          resolution: resolveGpcSignal({
            navigationId,
            observations: [
              {
                navigationId,
                observedAtMs: NOW,
                source: "browser",
                value: "enabled",
              },
            ],
          }),
          whenEnabled: { purposeIds: ["advertising"] },
        }),
      });

      expect(active(page)).toEqual(["analytics-script"]);
      expect(accessOf(started, "analytics-script")).toEqual({
        access: "allowed",
        basis: "opt-out-region",
      });
      expect(accessOf(started, "advertising-script")).toEqual({
        access: "blocked",
        blockReasons: expect.arrayContaining(["privacy-signal"]) as unknown,
      });
    });

    it("restricts nothing when the browser does not send the signal", async () => {
      const page = openPage(false);

      const started = await start("bootstrapOpenCookie", page, {
        globalPrivacyControl: { purposeIds: ["analytics"] },
      });

      expect(active(page)).toEqual(["analytics-script"]);
      expect(accessOf(started, "analytics-script")).toEqual({
        access: "allowed",
        basis: "opt-out-region",
      });
    });
  });

  // Behaviour 7 (invariant 7).
  describe.each(ENTRIES)("Consent Mode through %s", (entry) => {
    it.each([
      ["a resource mapping", RESOURCE_MAPPING],
      ["a purpose mapping", PURPOSE_MAPPING],
    ] as const)(
      "sends the denied default first, then one update granting analytics_storage after the read, with %s",
      async (_case, mapping) => {
        const page = openPage();
        const calls: unknown[][] = [];

        await start(entry, page, {
          googleConsentMode: consentMode(page, calls, mapping),
        });

        expect(calls).toEqual([
          ["consent", "default", DENIED],
          ["consent", "update", { ...DENIED, analytics_storage: "granted" }],
        ]);
        const { timeline } = page;
        expect(timeline.indexOf("storage:read")).toBeGreaterThan(
          timeline.indexOf("consent:default"),
        );
        expect(timeline.indexOf("consent:update")).toBeGreaterThan(
          timeline.indexOf("storage:read"),
        );
      },
    );

    it.each([
      ["a resource mapping", RESOURCE_MAPPING],
      ["a purpose mapping", PURPOSE_MAPPING],
    ] as const)(
      "grants analytics_storage in no update while Global Privacy Control restricts analytics, with %s",
      async (_case, mapping) => {
        const page = openPage(true);
        const calls: unknown[][] = [];

        await start(entry, page, {
          globalPrivacyControl: { purposeIds: ["analytics"] },
          googleConsentMode: consentMode(page, calls, mapping),
        });

        expect(calls[0]).toEqual(["consent", "default", DENIED]);
        expect(
          calls.filter(
            ([, action, state]) =>
              action === "update" &&
              (state as Record<string, unknown>)["analytics_storage"] ===
                "granted",
          ),
        ).toEqual([]);
        expect(active(page)).toEqual([]);
      },
    );
  });
});
