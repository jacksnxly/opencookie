import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentReceipt,
  type OpenCookie,
  type PolicyDefinition,
  type RegionProfileOptions,
  type StorageLike,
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
} from "./index.js";

// A site may name regions where some purposes run until the visitor objects
// (owner's rule, 2026-12-01). Core decides; both programmatic bootstraps hand
// the site's regionProfile to createOpenCookie as it is, and the page renders
// what core decided. Each page declares two optional scripts, analytics and
// advertising, and the profile lets analytics run in the United States.

const NOW = 1_700_000_000_000;
const STORAGE_KEY = "opencookie.consent";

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

const ANALYTICS_SRC = "https://metrics.example.test/m.js";

const SCRIPTS = [
  `<script type="text/plain" data-src="${ANALYTICS_SRC}"`,
  ' data-oc-resource="analytics-script" data-oc-category="analytics"></script>',
  '<script type="text/plain" data-src="https://ads.example.test/a.js"',
  ' data-oc-resource="advertising-script" data-oc-category="advertising"></script>',
].join("");

const SETTINGS_LINK =
  '<footer><a href="#privacy" data-oc-open-preferences>Cookie settings</a></footer>';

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
  /** Each receipt the site's receipt port received. */
  readonly receipts: ConsentReceipt[];
  readonly reload: ReturnType<typeof vi.fn>;
  readonly window: Window;
}

function openPage(markup = SCRIPTS): Page {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = markup;
  const document = window.document as unknown as Document;
  const events: OpenCookieChangeDetail[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  });
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  cleanups.push(() => {
    window.close();
  });
  return { document, events, receipts: [], reload, window };
}

/** Web Storage kept in memory, with each call the store made to it. */
function memoryStorage(entries = new Map<string, string>()) {
  const calls: string[] = [];
  const storage: StorageLike = {
    getItem: (key) => {
      calls.push(`read:${key}`);
      return entries.get(key) ?? null;
    },
    removeItem: (key) => {
      calls.push(`remove:${key}`);
      entries.delete(key);
    },
    setItem: (key, value) => {
      calls.push(`write:${key}`);
      entries.set(key, value);
    },
  };
  return { calls, entries, storage };
}

function sequentialIds(): (kind: string) => string {
  let sequence = 0;
  return (kind) => `${kind}-${String((sequence += 1))}`;
}

function configured(
  page: Page,
  options: BootstrapOpenCookieOptions,
): BootstrapOpenCookieOptions {
  return {
    document: page.document,
    idGenerator: sequentialIds(),
    now: () => NOW,
    policyDefinition: POLICY,
    receipt: (receipt) => {
      page.receipts.push(receipt);
      return Promise.resolve();
    },
    ...options,
  };
}

/**
 * The options with Global Privacy Control wired to the profile's purposes,
 * which a profile requires. Wiring it is not sending the signal. A site that
 * brings its own privacyRestrictions or globalPrivacyControl keeps them.
 */
function withGpc(
  options: BootstrapOpenCookieOptions,
  regionProfile: RegionProfileOptions | undefined,
): BootstrapOpenCookieOptions {
  if (
    regionProfile === undefined ||
    options.globalPrivacyControl !== undefined ||
    options.privacyRestrictions !== undefined
  ) {
    return options;
  }
  return {
    ...options,
    globalPrivacyControl: { purposeIds: regionProfile.optOutPurposeIds },
  };
}

/** Restrictions a site resolved itself, for a page whose browser sends no signal. */
function siteResolvedRestrictions(purposeIds: readonly string[]) {
  const navigationId = "https://shop.example.test/";
  return resolveGpcRestrictions({
    resolution: resolveGpcSignal({ navigationId, observations: [] }),
    whenEnabled: { purposeIds },
  });
}

/** bootstrapOpenCookie on the page, with the profile when one is given. */
function bootstrap(
  page: Page,
  options: BootstrapOpenCookieOptions = {},
  regionProfile?: RegionProfileOptions,
): BootstrappedOpenCookie {
  const base = configured(page, withGpc(options, regionProfile));
  const started =
    regionProfile === undefined
      ? bootstrapOpenCookie(base)
      : bootstrapOpenCookie({ ...base, regionProfile });
  cleanups.push(() => {
    started.destroy();
  });
  return started;
}

/** The entry on the page, with the profile when one is given. */
async function start(
  entry: Entry,
  page: Page,
  options: BootstrapOpenCookieOptions = {},
  regionProfile?: RegionProfileOptions,
): Promise<BootstrappedOpenCookie> {
  if (entry === "bootstrapOpenCookie") {
    return bootstrap(page, options, regionProfile);
  }
  const base = configured(page, withGpc(options, regionProfile));
  const started = await (regionProfile === undefined
    ? bootstrapOpenCookieFromHead(base)
    : bootstrapOpenCookieFromHead({ ...base, regionProfile }));
  cleanups.push(() => {
    started.destroy();
  });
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

/** What the visitor and the site see once the page is ready. */
async function shown(page: Page, started: BootstrappedOpenCookie) {
  await started.ready;
  await settle();
  const { runtime } = started.client.getSnapshot();
  return {
    access: Object.fromEntries(
      runtime.effectiveAccess.resources.map((resource) => [
        resource.resourceId,
        resource.access === "allowed"
          ? `allowed:${resource.basis}`
          : `blocked:${resource.blockReasons.join(",")}`,
      ]),
    ),
    active: active(page),
    bar: page.document.querySelector(".oc-bar") !== null,
    events: [...page.events],
    launcher: page.document.querySelector('[data-oc-action="open"]') !== null,
    receipts: page.receipts.map((receipt) => receipt.method),
    reloads: page.reload.mock.calls.length,
  };
}

/** Whether the bar was ever inserted, even for a moment. */
function watchForBar(page: Page): () => boolean {
  let seen = false;
  const Observer = page.document.defaultView?.MutationObserver;
  if (Observer === undefined) throw new Error("The page needs observers.");
  const observer = new Observer((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        const element = node as Element;
        if (
          element.matches(".oc-bar") ||
          element.querySelector(".oc-bar") !== null
        ) {
          seen = true;
        }
      }
    }
  });
  observer.observe(page.document.body, { childList: true, subtree: true });
  cleanups.push(() => {
    observer.disconnect();
  });
  return () => seen;
}

/** What createOpenCookie throws for the profile on the same policy. */
function coreRefusal(regionProfile: RegionProfileOptions): unknown {
  const defined = definePolicy(POLICY);
  if (!defined.ok) throw new Error("The test policy must be valid.");
  const resources = defineResourcePolicy({
    policy: defined.policy,
    resources: [],
    services: [],
  });
  if (!resources.ok) throw new Error("The test resources must be valid.");
  try {
    createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: sequentialIds(),
      now: () => NOW,
      policySnapshot: createPolicySnapshot({
        catalogueRevision: "catalogue-1",
        policy: defined.policy,
        policyVersion: "policy-1",
      }),
      regionProfile,
      resourcePolicy: resources.resourcePolicy,
      store: createLocalStorageDecisionStore({
        key: STORAGE_KEY,
        schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
        storage: memoryStorage().storage,
      }),
    });
  } catch (error) {
    return error;
  }
  return undefined;
}

/** Storage holding what an earlier page, without a profile, stored. */
async function storedAfter(
  decide: (client: OpenCookie) => Promise<unknown>,
): Promise<Map<string, string>> {
  const page = openPage();
  const memory = memoryStorage();
  const started = bootstrap(page, {
    now: () => NOW - 60_000,
    storage: memory.storage,
  });
  await started.ready;
  await decide(started.client);
  await settle();
  started.destroy();
  return new Map(memory.entries);
}

describe("bootstrapOpenCookie and bootstrapOpenCookieFromHead with a region profile", () => {
  // Behaviour 1: each entry takes regionProfile and hands it to core
  // unchanged; a malformed one is refused with core's own TypeError.
  describe.each(ENTRIES)("%s hands regionProfile to core", (entry) => {
    it("runs the profile's purpose in a listed region, by core's opt-out-region default", async () => {
      const page = openPage();

      const started = await start(entry, page, {}, PROFILE);
      await started.ready;
      await settle();

      expect(active(page)).toEqual(["analytics-script"]);
      expect(accessOf(started, "analytics-script")).toEqual({
        access: "allowed",
        basis: "opt-out-region",
      });
      expect(page.document.querySelector(".oc-bar")).toBeNull();
    });

    it.each([
      ['a region with a leading space (" US-CA")', " US-CA"],
      [
        // U+017F, the long s, upper-cases to "S" only outside ASCII.
        'a region that reads "US-CA" only after non-ASCII upper-casing ("u\u017F-ca")',
        "u\u017F-ca",
      ],
    ] as const)(
      "passes %s as it is, which core treats as unknown, so the page prompts as today",
      async (_case, region) => {
        const control = openPage();
        const listed = openPage();

        const today = await shown(control, await start(entry, control));
        const withProfile = await shown(
          listed,
          await start(entry, listed, {}, { ...PROFILE, region }),
        );

        expect(withProfile).toEqual(today);
        expect(withProfile.bar).toBe(true);
        expect(withProfile.active).toEqual([]);
      },
    );

    it.each([
      [
        'a region code that is not ISO 3166 ("USA")',
        { ...PROFILE, optOutRegions: ["USA"] },
      ],
      ["an empty region list", { ...PROFILE, optOutRegions: [] }],
      [
        'a purpose the policy lacks ("marketing")',
        { ...PROFILE, optOutPurposeIds: ["marketing"] },
      ],
    ] as const)(
      "refuses %s with core's TypeError before anything mounts",
      async (_case, regionProfile) => {
        const expected = coreRefusal(regionProfile);
        expect(expected).toBeInstanceOf(TypeError);
        const page = openPage();
        const memory = memoryStorage();

        let thrown: unknown;
        try {
          await start(
            entry,
            page,
            {
              // A profile naming an unknown purpose cannot be wired to GPC,
              // so the site resolves the signal itself.
              privacyRestrictions: siteResolvedRestrictions(["analytics"]),
              storage: memory.storage,
            },
            regionProfile,
          );
        } catch (error) {
          thrown = error;
        }

        expect(thrown).toBeInstanceOf(TypeError);
        expect((thrown as Error).message).toBe((expected as Error).message);
        expect(page.document.querySelector("[data-oc-root]")).toBeNull();
        expect(
          page.document.querySelector("style[data-opencookie]"),
        ).toBeNull();
        expect(memory.calls).toEqual([]);
        expect(active(page)).toEqual([]);
        expect(page.events).toEqual([]);
      },
    );
  });

  // Behaviour 2: a listed region and an empty store.
  describe("the default in a listed region on an empty store", () => {
    it("starts the declared analytics script once the bootstrap is ready, and not before the read", async () => {
      const page = openPage();

      const started = bootstrap(page, {}, PROFILE);
      // Before the stored decision is read, nothing optional runs.
      expect(active(page)).toEqual([]);
      await started.ready;

      expect(active(page)).toEqual(["analytics-script"]);
      expect(
        page.document
          .querySelector('script[data-oc-active-resource="analytics-script"]')
          ?.getAttribute("src"),
      ).toBe(ANALYTICS_SRC);
    });

    it("announces analytics permitted once, as the state the page loaded with", async () => {
      const page = openPage();

      const started = bootstrap(page, {}, PROFILE);
      await started.ready;
      await settle();
      await started.client.refresh();
      await settle();

      // restored: true. The first event on every page reports the state it
      // loaded with: on a first visit without a profile it is already true
      // with nothing stored (change-event.test.ts), so it never meant that a
      // record exists. The default is that state; the visitor changed nothing
      // on this page. A bridge that starts its vendor from the restored state
      // starts it, and one that reads restored: false as the visitor's own
      // new choice is not told a choice happened.
      expect(page.events).toEqual([
        { permitted: ["analytics"], restored: true, revoked: [] },
      ]);
    });

    it.each([
      ["the launcher", SCRIPTS, true, '[data-oc-action="open"]'],
      [
        "the page's own data-oc-open-preferences link",
        `${SCRIPTS}${SETTINGS_LINK}`,
        false,
        "[data-oc-open-preferences]",
      ],
    ] as const)(
      "never opens the bar, and keeps %s to open the choices",
      async (_case, markup, launcher, entryPoint) => {
        const page = openPage(markup);
        const barSeen = watchForBar(page);

        const started = bootstrap(page, { launcher }, PROFILE);
        await started.ready;
        await settle();

        expect(active(page)).toEqual(["analytics-script"]);
        expect(barSeen()).toBe(false);
        expect(page.document.querySelector(".oc-bar")).toBeNull();
        expect(
          page.document.querySelector('[data-oc-action="open"]') !== null,
        ).toBe(launcher);
        page.document.querySelector<HTMLElement>(entryPoint)?.click();
        expect(
          page.document.querySelector<HTMLDialogElement>("dialog.oc-panel")
            ?.open,
        ).toBe(true);
      },
    );

    it("writes nothing to the store and sends no receipt", async () => {
      const page = openPage();

      const started = bootstrap(page, {}, PROFILE);
      await started.ready;
      await settle();
      await started.client.refresh();
      await settle();

      expect(accessOf(started, "analytics-script")).toEqual({
        access: "allowed",
        basis: "opt-out-region",
      });
      expect(page.window.localStorage.getItem(STORAGE_KEY)).toBeNull();
      expect(page.window.localStorage.length).toBe(0);
      expect(started.client.getSnapshot().record).toBeUndefined();
      expect(page.receipts).toEqual([]);
    });

    it("keeps advertising, which the profile does not name, blocked", async () => {
      const page = openPage();

      const started = bootstrap(page, {}, PROFILE);
      await started.ready;
      await settle();

      expect(active(page)).toEqual(["analytics-script"]);
      expect(accessOf(started, "advertising-script")).toEqual({
        access: "blocked",
        blockReasons: ["first-visit"],
      });
      expect(
        page.document.querySelector<HTMLScriptElement>(
          'script[data-oc-resource="advertising-script"]',
        )?.type,
      ).toBe("text/plain");
    });
  });

  // Behaviour 3 (invariant 1): every other page is today's page.
  describe("no default", () => {
    it.each([
      ["no profile", undefined],
      [
        "the visitor's region is missing",
        {
          optOutPurposeIds: PROFILE.optOutPurposeIds,
          optOutRegions: PROFILE.optOutRegions,
        },
      ],
      ['the region is empty ("")', { ...PROFILE, region: "" }],
      ['the region is not a code ("USA")', { ...PROFILE, region: "USA" }],
      ['the visitor\'s "CA" is not listed', { ...PROFILE, region: "CA" }],
    ] as const)(
      "prompts and runs nothing on a first visit when %s, as today",
      async (_case, regionProfile) => {
        const control = openPage();
        const listed = openPage();
        const controlStorage = memoryStorage();
        const listedStorage = memoryStorage();

        const today = await shown(
          control,
          bootstrap(control, { storage: controlStorage.storage }),
        );
        const withProfile = await shown(
          listed,
          bootstrap(listed, { storage: listedStorage.storage }, regionProfile),
        );

        expect(withProfile).toEqual(today);
        expect(withProfile.bar).toBe(true);
        expect(withProfile.active).toEqual([]);
        expect(withProfile.events).toEqual([
          { permitted: [], restored: true, revoked: [] },
        ]);
        expect(listedStorage.calls).toEqual(controlStorage.calls);
        expect(listedStorage.entries.size).toBe(0);
      },
    );

    it.each([
      [
        "an active choice that grants advertising and denies analytics",
        (client: OpenCookie) => client.savePreferences(["advertising"]),
      ],
      ["a reject-all", (client: OpenCookie) => client.rejectAll()],
      [
        "a withdrawal",
        async (client: OpenCookie) => {
          await client.acceptAll();
          return client.withdrawConsent();
        },
      ],
    ] as const)(
      "keeps today's page for %s stored in a listed region",
      async (_case, decide) => {
        const stored = await storedAfter(decide);
        expect(stored.has(STORAGE_KEY)).toBe(true);
        const control = openPage();
        const listed = openPage();
        const controlStorage = memoryStorage(new Map(stored));
        const listedStorage = memoryStorage(new Map(stored));

        const today = await shown(
          control,
          bootstrap(control, { storage: controlStorage.storage }),
        );
        const withProfile = await shown(
          listed,
          bootstrap(listed, { storage: listedStorage.storage }, PROFILE),
        );

        expect(withProfile).toEqual(today);
        expect(withProfile.bar).toBe(false);
        expect(withProfile.active).not.toContain("analytics-script");
        expect(withProfile.access["analytics-script"]).not.toBe(
          "allowed:opt-out-region",
        );
        expect([...listedStorage.entries]).toEqual([...controlStorage.entries]);
      },
    );
  });
});

describe("a regionProfile needs Global Privacy Control for its purposes", () => {
  const MESSAGE =
    "regionProfile requires globalPrivacyControl for each of its purposes, or privacyRestrictions.";

  /** What the entry throws or rejects with for the options, and what mounted. */
  async function refusal(
    entry: Entry,
    options: Partial<BootstrapOpenCookieOptions>,
    regionProfile: RegionProfileOptions = PROFILE,
  ) {
    const page = openPage();
    const base = {
      ...configured(page, {}),
      ...options,
      regionProfile,
    };
    let thrown: unknown;
    try {
      const started =
        entry === "bootstrapOpenCookie"
          ? bootstrapOpenCookie(base)
          : await bootstrapOpenCookieFromHead(base);
      cleanups.push(() => {
        started.destroy();
      });
    } catch (error) {
      thrown = error;
    }
    await settle();
    return {
      root: page.document.querySelector("[data-oc-root]") !== null,
      thrown,
    };
  }

  describe.each(ENTRIES)("%s", (entry) => {
    it("refuses a regionProfile without GPC for its purposes", async () => {
      const result = await refusal(entry, {});

      expect(result.thrown).toBeInstanceOf(TypeError);
      expect(result.thrown).toEqual(new TypeError(MESSAGE));
      expect(result.root).toBe(false);
    });

    it("refuses globalPrivacyControl.purposeIds that miss a purpose of the profile", async () => {
      const result = await refusal(entry, {
        globalPrivacyControl: { purposeIds: ["advertising"] },
      });

      expect(result.thrown).toBeInstanceOf(TypeError);
      expect(result.thrown).toEqual(new TypeError(MESSAGE));
      expect(result.root).toBe(false);
    });

    it("refuses globalPrivacyControl.purposeIds that cover only some purposes of the profile", async () => {
      const result = await refusal(
        entry,
        { globalPrivacyControl: { purposeIds: ["analytics"] } },
        { ...PROFILE, optOutPurposeIds: ["analytics", "advertising"] },
      );

      expect(result.thrown).toEqual(new TypeError(MESSAGE));
      expect(result.root).toBe(false);
    });

    it("accepts a regionProfile with privacyRestrictions", async () => {
      const page = openPage();
      const privacyRestrictions = siteResolvedRestrictions(["analytics"]);

      const started = await start(
        entry,
        page,
        { privacyRestrictions },
        PROFILE,
      );
      const result = await shown(page, started);

      expect(result.active).toEqual(["analytics-script"]);
      expect(result.access["analytics-script"]).toBe("allowed:opt-out-region");
    });
  });
});

describe("a browser that blocks localStorage under a region profile", () => {
  /** A window whose localStorage getter always throws, as a blocked one does. */
  function blockStorage(page: Page): void {
    Object.defineProperty(page.window, "localStorage", {
      configurable: true,
      get: () => {
        throw new page.window.DOMException(
          "Storage is blocked.",
          "SecurityError",
        );
      },
    });
  }

  it("does not apply the default when the browser blocks localStorage", async () => {
    const control = openPage();
    blockStorage(control);
    const today = await shown(control, bootstrap(control));
    const page = openPage();
    blockStorage(page);

    const result = await shown(page, bootstrap(page, {}, PROFILE));

    expect(result.active).toEqual([]);
    expect(Object.values(result.access)).not.toContain(
      "allowed:opt-out-region",
    );
    expect(result.bar).toBe(true);
    expect(result.bar).toBe(today.bar);
    expect(result.active).toEqual(today.active);
  });
});
