import { describe, expect, expectTypeOf, it } from "vitest";

import {
  createAutoOpenCookieFactory,
  type AutoOpenCookieRuntimeOptions,
} from "../../auto.js";
import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentRuntimeTransitionEffect,
  type EffectiveAccessPlan,
  type OpenCookieIdKind,
  type OpenCookieOptions,
  type OpenCookieSnapshot,
  type RegionProfileOptions,
  type StorageLike,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// Edges of the region profile default (owner's rule, 2026-12-01; rulings of
// 2026-12-01T13:57Z). A stored pending grant without a record is not an
// empty read; the auto product takes the same profile through its exact
// option list and validates it as createOpenCookie does; and the default's
// own signals never hold up initialization or a rejection.

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;
const STORAGE_KEY = "opencookie.consent";

type RegionProfile = NonNullable<OpenCookieOptions["regionProfile"]>;
type Client = ReturnType<typeof createOpenCookie>;

const PROFILE: RegionProfile = {
  optOutPurposeIds: ["analytics", "advertising"],
  optOutRegions: ["US"],
  region: "US-CA",
};

const OPT_OUT_DEFAULT = {
  "advertising-script": { access: "allowed", basis: "opt-out-region" },
  "analytics-script": { access: "allowed", basis: "opt-out-region" },
  "functional-script": { access: "blocked", blockReasons: ["first-visit"] },
} as const;

const REJECTED = {
  "advertising-script": {
    access: "blocked",
    blockReasons: ["denied", "purpose-dependency"],
  },
  "analytics-script": { access: "blocked", blockReasons: ["denied"] },
  "functional-script": { access: "blocked", blockReasons: ["denied"] },
} as const;

/** The three-purpose policy of the locked tests, or analytics alone as the auto product has it. */
function runtimePolicy(analyticsOnly = false) {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: analyticsOnly
        ? [{ id: "analytics" }]
        : [
            { id: "analytics" },
            { dependsOn: ["analytics"], id: "advertising" },
            { id: "functional" },
          ],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const policySnapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-policy-1",
    policy: catalogue.policy,
    policyVersion: "policy-1",
  });
  const resources = defineResourcePolicy({
    policy: catalogue.policy,
    resources: [
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "metrics",
      },
      ...(analyticsOnly
        ? []
        : [
            {
              access: "optional" as const,
              id: "advertising-script",
              purposeIds: ["advertising"],
              serviceId: "ads",
            },
            {
              access: "optional" as const,
              id: "functional-script",
              purposeIds: ["functional"],
              serviceId: "support-chat",
            },
          ]),
    ],
    services: analyticsOnly
      ? [{ id: "metrics" }]
      : [{ id: "ads" }, { id: "metrics" }, { id: "support-chat" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

/** One browser's local storage, kept in memory, with its reads and writes. */
interface TestBrowser {
  readonly entries: Map<string, string>;
  readonly events: string[];
  readonly storage: StorageLike;
}

function testBrowser(
  entries: ReadonlyMap<string, string> = new Map(),
): TestBrowser {
  const browser: TestBrowser = {
    entries: new Map(entries),
    events: [],
    storage: {
      getItem: (key) => {
        browser.events.push("storage:read");
        return browser.entries.get(key) ?? null;
      },
      removeItem: (key) => {
        browser.events.push("storage:remove");
        browser.entries.delete(key);
      },
      setItem: (key, value) => {
        browser.events.push("storage:write");
        browser.entries.set(key, value);
      },
    },
  };
  return browser;
}

function storedState(browser: TestBrowser): unknown {
  const raw = browser.entries.get(STORAGE_KEY);
  return raw === undefined ? undefined : (JSON.parse(raw) as unknown);
}

function permitted(effect: ConsentRuntimeTransitionEffect): string {
  return `[${effect.runtime.permittedPurposeIds.join(",")}]`;
}

/** The basis of every allowed resource in a plan. */
function bases(plan: EffectiveAccessPlan): string[] {
  return plan.resources.flatMap((resource) =>
    resource.access === "allowed" ? [resource.basis] : [],
  );
}

interface PageOptions {
  readonly analyticsOnly?: boolean;
  readonly broadcast?: (
    effect: ConsentRuntimeTransitionEffect,
  ) => Promise<void>;
  readonly now?: number;
  readonly reconcile?: (
    effect: ConsentRuntimeTransitionEffect,
  ) => Promise<void>;
  readonly regionProfile?: RegionProfile;
}

interface Page {
  /** The basis of every allowed resource each port call carried. */
  readonly bases: string[];
  readonly client: Client;
  /** Each port call, with the purposes its effect permits. */
  readonly ports: string[];
}

function openPage(browser: TestBrowser, options: PageOptions = {}): Page {
  const ports: string[] = [];
  const seen: string[] = [];
  let sequence = 0;
  const now = options.now ?? NOW;
  const shared = {
    broadcast: (effect: ConsentRuntimeTransitionEffect) => {
      ports.push(`broadcast:${permitted(effect)}`);
      seen.push(...bases(effect.runtime.effectiveAccess));
      return options.broadcast?.(effect) ?? Promise.resolve();
    },
    consentDurationMs: DAY_MS,
    idGenerator: (kind: OpenCookieIdKind) =>
      `${kind}-${String((sequence += 1))}`,
    now: () => now,
    ...runtimePolicy(options.analyticsOnly),
    receipt: (receipt: { readonly method: string }) => {
      ports.push(`receipt:${receipt.method}`);
      return Promise.resolve();
    },
    reconcile: (effect: ConsentRuntimeTransitionEffect) => {
      ports.push(`reconcile:${permitted(effect)}`);
      seen.push(...bases(effect.runtime.effectiveAccess));
      return options.reconcile?.(effect) ?? Promise.resolve();
    },
    store: createLocalStorageDecisionStore({
      key: STORAGE_KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: browser.storage,
    }),
  } satisfies OpenCookieOptions;
  const client =
    options.regionProfile === undefined
      ? createOpenCookie(shared)
      : createOpenCookie({ ...shared, regionProfile: options.regionProfile });
  return { bases: seen, client, ports };
}

function prompts(snapshot: OpenCookieSnapshot): boolean {
  return (
    snapshot.runtime.policyReconciliation?.prompt ??
    snapshot.runtime.consentEvaluation.prompt
  );
}

function access(snapshot: OpenCookieSnapshot) {
  return Object.fromEntries(
    snapshot.runtime.effectiveAccess.resources.map((resource) => [
      resource.resourceId,
      resource.access === "allowed"
        ? { access: resource.access, basis: resource.basis }
        : { access: resource.access, blockReasons: resource.blockReasons },
    ]),
  );
}

/** What a visitor or a site can observe, without generated identifiers. */
function behaviour(snapshot: OpenCookieSnapshot) {
  return {
    access: access(snapshot),
    diagnostics: snapshot.diagnostics,
    grantActivation: snapshot.grantActivation,
    lastPersistenceStatus: snapshot.lastPersistenceStatus,
    pendingGrant: snapshot.pendingGrant,
    preferencesOpen: snapshot.preferencesOpen,
    prompt: prompts(snapshot),
    readiness: snapshot.readiness,
    record:
      snapshot.record === undefined
        ? undefined
        : {
            decisions: snapshot.record.decisions,
            method: snapshot.record.method,
          },
    runtime: snapshot.runtime,
  };
}

/** Lets any signal work the read started finish before the log is read. */
function settled(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

/**
 * A browser whose earlier page staged an Accept all and never finished it:
 * its broadcast never settles, so the store keeps the pending marker and no
 * record.
 */
async function browserWithPendingGrant(): Promise<TestBrowser> {
  const browser = testBrowser();
  let broadcastStarted = (): void => undefined;
  const started = new Promise<void>((resolve) => {
    broadcastStarted = resolve;
  });
  const earlier = openPage(browser, {
    broadcast: () => {
      broadcastStarted();
      return new Promise<void>(() => undefined);
    },
    now: NOW - 60_000,
  });
  await earlier.client.initialize();
  void earlier.client.acceptAll();
  await started;
  return browser;
}

describe("the region profile default at its edges", () => {
  describe("a store that holds a pending grant and no record", () => {
    it("is not an empty read: the page behaves as without the profile and never shows the default", async () => {
      const marked = await browserWithPendingGrant();
      expect(storedState(marked)).toHaveProperty("pendingGrant");
      expect(storedState(marked)).not.toHaveProperty("record");

      const controlBrowser = testBrowser(marked.entries);
      const listedBrowser = testBrowser(marked.entries);
      const control = openPage(controlBrowser);
      const listed = openPage(listedBrowser, { regionProfile: PROFILE });
      const shown: string[] = [];
      listed.client.subscribe(() => {
        shown.push(
          ...bases(listed.client.getSnapshot().runtime.effectiveAccess),
        );
      });
      await control.client.initialize();
      await listed.client.initialize();
      await settled();

      expect(shown).not.toContain("opt-out-region");
      expect(listed.bases).not.toContain("opt-out-region");
      expect(behaviour(listed.client.getSnapshot())).toEqual(
        behaviour(control.client.getSnapshot()),
      );
      expect(listed.ports).toEqual(control.ports);
      expect([...listedBrowser.entries]).toEqual([...controlBrowser.entries]);

      // The same profile does start the default on an empty store: it is live.
      const fresh = openPage(testBrowser(), { regionProfile: PROFILE });
      await fresh.client.initialize();
      expect(access(fresh.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);
    });
  });

  describe("a choice attempted before the read", () => {
    it.each([
      [
        "an Accept all",
        (client: Client) => client.acceptAll(),
        {
          "advertising-script": {
            access: "allowed",
            basis: "explicit-consent",
          },
          "analytics-script": { access: "allowed", basis: "explicit-consent" },
          "functional-script": { access: "allowed", basis: "explicit-consent" },
        },
      ],
      ["a Reject all", (client: Client) => client.rejectAll(), REJECTED],
    ] as const)(
      "keeps the default off for the page after %s, though the read finds the store empty",
      async (_case, choose, decided) => {
        const page = openPage(testBrowser(), { regionProfile: PROFILE });
        const shown: string[] = [];
        page.client.subscribe(() => {
          shown.push(
            ...bases(page.client.getSnapshot().runtime.effectiveAccess),
          );
        });

        // The choice comes first; the client reads the store for it.
        await choose(page.client);
        await page.client.initialize();
        await settled();

        expect(shown).not.toContain("opt-out-region");
        expect(page.bases).not.toContain("opt-out-region");
        expect(access(page.client.getSnapshot())).toEqual(decided);
      },
    );
  });

  describe("the auto product's runtime options", () => {
    const AUTO_PROFILE: RegionProfile = {
      optOutPurposeIds: ["analytics"],
      optOutRegions: ["US"],
      region: "US-CA",
    };

    function autoPage(
      browser: TestBrowser,
      extra: Partial<AutoOpenCookieRuntimeOptions> = {},
    ) {
      const ports: string[] = [];
      let sequence = 0;
      const factory = createAutoOpenCookieFactory({
        consentDurationMs: DAY_MS,
      });
      const client = factory.create({
        broadcast: (effect) => {
          ports.push(`broadcast:${permitted(effect)}`);
          return Promise.resolve();
        },
        idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
        now: () => NOW,
        persistence: { kind: "local-storage", storage: browser.storage },
        reconcile: (effect) => {
          ports.push(`reconcile:${permitted(effect)}`);
          return Promise.resolve();
        },
        resources: [{ id: "analytics-script", serviceId: "metrics" }],
        ...extra,
      });
      return { client, ports };
    }

    it("accepts regionProfile and applies the default after a real empty read, and still rejects any other key", async () => {
      const browser = testBrowser();
      const page = autoPage(browser, { regionProfile: AUTO_PROFILE });

      await page.client.initialize();
      await settled();

      const snapshot = page.client.getSnapshot();
      expect(access(snapshot)).toEqual({
        "analytics-script": { access: "allowed", basis: "opt-out-region" },
      });
      expect(snapshot.runtime.permittedPurposeIds).toEqual(["analytics"]);
      expect(prompts(snapshot)).toBe(false);
      expect(snapshot.record).toBeUndefined();
      expect(page.ports).toEqual([
        "broadcast:[analytics]",
        "reconcile:[analytics]",
      ]);
      expect(
        browser.events.filter((event) => event !== "storage:read"),
      ).toEqual([]);

      // Without the profile the same page is today's first visit.
      const control = autoPage(testBrowser());
      await control.client.initialize();
      expect(access(control.client.getSnapshot())).toEqual({
        "analytics-script": {
          access: "blocked",
          blockReasons: ["first-visit"],
        },
      });
      expect(prompts(control.client.getSnapshot())).toBe(true);

      // The list gained one key and nothing else.
      expect(
        thrownBy(() =>
          autoPage(testBrowser(), {
            regionProfile: AUTO_PROFILE,
            ...({ regionProfiles: AUTO_PROFILE } as object),
          }),
        ),
      ).toEqual(new TypeError("Invalid auto consent runtime options."));
    });

    it("types regionProfile exactly as createOpenCookie's RegionProfileOptions", () => {
      expectTypeOf<
        NonNullable<AutoOpenCookieRuntimeOptions["regionProfile"]>
      >().toEqualTypeOf<RegionProfileOptions>();
    });

    it("keeps the auto product's own GPC restriction over the default", async () => {
      const page = autoPage(testBrowser(), {
        gpc: {
          navigationId: "https://example.com/",
          observations: [
            { observedAtMs: NOW - 1_000, source: "browser", value: "enabled" },
          ],
        },
        regionProfile: AUTO_PROFILE,
      });

      await page.client.initialize();
      await settled();

      const snapshot = page.client.getSnapshot();
      expect(access(snapshot)["analytics-script"]).toEqual({
        access: "blocked",
        blockReasons: expect.arrayContaining(["privacy-signal"]) as unknown,
      });
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(page.ports.filter((port) => !port.endsWith(":[]"))).toEqual([]);
    });

    it.each([
      ['a code that is not ISO 3166 ("USA")', { optOutRegions: ["USA"] }],
      [
        'a code that is "US" only after non-ASCII upper-casing ("uſ")',
        { optOutRegions: ["uſ"] },
      ],
      ["an empty region list", { optOutRegions: [] }],
      [
        'a duplicate region in another case ("US" and "us")',
        { optOutRegions: ["US", "us"] },
      ],
      [
        "a region entry that is not a string",
        { optOutRegions: [840 as unknown as string] },
      ],
      ['an unknown purpose ("marketing")', { optOutPurposeIds: ["marketing"] }],
      ["an empty purpose list", { optOutPurposeIds: [] }],
      [
        'a duplicate purpose ("analytics" twice)',
        { optOutPurposeIds: ["analytics", "analytics"] },
      ],
    ] as const)(
      "rejects %s with the TypeError createOpenCookie throws for it",
      (_case, change) => {
        for (const regionProfile of [
          { ...AUTO_PROFILE, ...change },
          { ...AUTO_PROFILE, ...change, region: "DE" },
        ]) {
          const browser = testBrowser();
          const generic = thrownBy(() =>
            openPage(testBrowser(), { analyticsOnly: true, regionProfile }),
          );
          const auto = thrownBy(() => autoPage(browser, { regionProfile }));

          expect((auto as Error | undefined)?.message).toBe(
            (generic as Error | undefined)?.message,
          );
          expect(auto).toBeInstanceOf(TypeError);
          expect(browser.events).toEqual([]);
        }
      },
    );
  });

  describe("the default's own signals", () => {
    it("hold up neither initialization nor a reject-all when the default's broadcast never settles", async () => {
      const browser = testBrowser();
      const page = openPage(browser, {
        broadcast: (effect) =>
          effect.record === undefined
            ? new Promise<void>(() => undefined)
            : Promise.resolve(),
        regionProfile: PROFILE,
      });

      await page.client.initialize();
      expect(access(page.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);

      await expect(page.client.rejectAll()).resolves.toMatchObject({
        outcome: "committed",
      });
      expect(access(page.client.getSnapshot())).toEqual(REJECTED);
      // The stalled call was the default's; every later one blocks.
      expect(page.ports[0]).toBe("broadcast:[advertising,analytics]");
      expect(page.ports).toContain("reconcile:[]");
      expect(
        page.ports
          .slice(1)
          .filter(
            (port) => !port.startsWith("receipt:") && !port.endsWith(":[]"),
          ),
      ).toEqual([]);
      expect(storedState(browser)).toMatchObject({
        record: { method: "reject-all" },
      });
    });

    it("are retried by refresh after a failed broadcast, which initialization does not wait for", async () => {
      let failing = true;
      const page = openPage(testBrowser(), {
        broadcast: () =>
          failing
            ? Promise.reject(new Error("Consent Mode is unavailable."))
            : Promise.resolve(),
        regionProfile: PROFILE,
      });

      await expect(page.client.initialize()).resolves.toMatchObject({
        readiness: "ready",
      });
      await settled();

      expect(access(page.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);
      // Resources start only after the signal went out.
      expect(page.ports).toEqual(["broadcast:[advertising,analytics]"]);

      failing = false;
      await page.client.refresh();

      expect(page.ports).toEqual([
        "broadcast:[advertising,analytics]",
        "broadcast:[advertising,analytics]",
        "reconcile:[advertising,analytics]",
      ]);
      expect(access(page.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);
    });

    it("are retried by refresh from a failed reconcile, without another broadcast", async () => {
      let failing = true;
      const page = openPage(testBrowser(), {
        reconcile: () =>
          failing
            ? Promise.reject(new Error("A script did not start."))
            : Promise.resolve(),
        regionProfile: PROFILE,
      });

      await page.client.initialize();
      await settled();
      expect(page.ports).toEqual([
        "broadcast:[advertising,analytics]",
        "reconcile:[advertising,analytics]",
      ]);

      failing = false;
      await page.client.refresh();

      expect(page.ports).toEqual([
        "broadcast:[advertising,analytics]",
        "reconcile:[advertising,analytics]",
        "reconcile:[advertising,analytics]",
      ]);
      expect(access(page.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);
    });

    it("stop at the first choice: a held default broadcast is not followed by the default's reconcile", async () => {
      let release = (): void => undefined;
      let started = (): void => undefined;
      const broadcastStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const page = openPage(testBrowser(), {
        broadcast: (effect) => {
          if (effect.record !== undefined) return Promise.resolve();
          started();
          return new Promise<void>((resolve) => {
            release = resolve;
          });
        },
        regionProfile: PROFILE,
      });

      await page.client.initialize();
      await broadcastStarted;
      const accepted = page.client.acceptAll();
      await settled();
      release();
      await accepted;
      await settled();

      // Only the choice's own reconcile runs; the default's never does.
      expect(
        page.ports.filter((port) => port.startsWith("reconcile:")),
      ).toEqual(["reconcile:[advertising,analytics,functional]"]);
    });
  });
});
