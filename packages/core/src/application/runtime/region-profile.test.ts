import { describe, expect, it, vi } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type AllowedResourceAccess,
  type ConsentReceipt,
  type ConsentRuntimeTransitionEffect,
  type OpenCookieIdKind,
  type OpenCookieOptions,
  type OpenCookieSnapshot,
  type ProcessingRestrictionSet,
  type StorageLike,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// A site may name regions where some purposes run until the visitor objects
// (owner's rule, 2026-12-01). The default applies only after a successful read
// of an empty store, in a listed region, before any choice on the page. Every
// other path behaves as it does without a profile, so most cases open the
// same page twice, once without the profile, and compare what each shows.
// Each test reads what the banner and the resource gate read: the permitted
// purposes, each resource's access, basis and block reasons, and the prompt
// that opens the bar.

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;
const STORAGE_KEY = "opencookie.consent";

// The new basis is public contract, so on the base this does not compile.
const OPT_OUT_REGION: AllowedResourceAccess["basis"] = "opt-out-region";

type RegionProfile = NonNullable<OpenCookieOptions["regionProfile"]>;
type Client = ReturnType<typeof createOpenCookie>;

const PROFILE: RegionProfile = {
  optOutPurposeIds: ["analytics", "advertising"],
  optOutRegions: ["US"],
  region: "US-CA",
};

/** Today's first visit: everything optional blocked until the visitor decides. */
const FIRST_VISIT = {
  "advertising-script": {
    access: "blocked",
    blockReasons: ["first-visit", "purpose-dependency"],
  },
  "analytics-script": { access: "blocked", blockReasons: ["first-visit"] },
  "functional-script": { access: "blocked", blockReasons: ["first-visit"] },
} as const;

/** The profile's purposes run by default; the rest waits as on a first visit. */
const OPT_OUT_DEFAULT = {
  "advertising-script": { access: "allowed", basis: OPT_OUT_REGION },
  "analytics-script": { access: "allowed", basis: OPT_OUT_REGION },
  "functional-script": { access: "blocked", blockReasons: ["first-visit"] },
} as const;

/** Today's access after a reject-all. */
const REJECTED = {
  "advertising-script": {
    access: "blocked",
    blockReasons: ["denied", "purpose-dependency"],
  },
  "analytics-script": { access: "blocked", blockReasons: ["denied"] },
  "functional-script": { access: "blocked", blockReasons: ["denied"] },
} as const;

function runtimePolicy(policyVersion = "policy-1") {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [
        { id: "analytics" },
        { dependsOn: ["analytics"], id: "advertising" },
        { id: "functional" },
      ],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const policySnapshot = createPolicySnapshot({
    catalogueRevision: `catalogue-${policyVersion}`,
    policy: catalogue.policy,
    policyVersion,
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
      {
        access: "optional",
        id: "advertising-script",
        purposeIds: ["advertising"],
        serviceId: "ads",
      },
      {
        access: "optional",
        id: "functional-script",
        purposeIds: ["functional"],
        serviceId: "support-chat",
      },
    ],
    services: [{ id: "ads" }, { id: "metrics" }, { id: "support-chat" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

/** One browser's local storage, kept in memory, with its reads and writes. */
interface TestBrowser {
  blockReads: boolean;
  readonly entries: Map<string, string>;
  readonly events: string[];
  failNextWrite: boolean;
  readonly storage: StorageLike;
}

function testBrowser(
  entries: ReadonlyMap<string, string> = new Map(),
): TestBrowser {
  const browser: TestBrowser = {
    blockReads: false,
    entries: new Map(entries),
    events: [],
    failNextWrite: false,
    storage: {
      getItem: (key) => {
        browser.events.push("storage:read");
        if (browser.blockReads) throw new Error("Storage is blocked.");
        return browser.entries.get(key) ?? null;
      },
      removeItem: (key) => {
        browser.events.push("storage:remove");
        browser.entries.delete(key);
      },
      setItem: (key, value) => {
        browser.events.push("storage:write");
        if (browser.failNextWrite) {
          browser.failNextWrite = false;
          throw new Error("Storage quota exceeded.");
        }
        browser.entries.set(key, value);
      },
    },
  };
  return browser;
}

function reads(browser: TestBrowser): number {
  return browser.events.filter((event) => event === "storage:read").length;
}

function storedMethod(browser: TestBrowser): string | undefined {
  const raw = browser.entries.get(STORAGE_KEY);
  if (raw === undefined) return undefined;
  return (JSON.parse(raw) as { readonly record?: { readonly method: string } })
    .record?.method;
}

interface PageOptions {
  readonly now?: number;
  readonly policyVersion?: string;
  readonly privacyRestrictions?: ProcessingRestrictionSet;
  readonly regionProfile?: RegionProfile;
}

interface Page {
  readonly client: Client;
  /** The kind of each identifier the client asked for. */
  readonly idKinds: OpenCookieIdKind[];
  /** Each port call, with the purposes its effect permits. */
  readonly ports: string[];
}

function openPage(browser: TestBrowser, options: PageOptions = {}): Page {
  const idKinds: OpenCookieIdKind[] = [];
  const ports: string[] = [];
  const permitted = (effect: ConsentRuntimeTransitionEffect) =>
    `[${effect.runtime.permittedPurposeIds.join(",")}]`;
  let sequence = 0;
  const now = options.now ?? NOW;
  const shared = {
    broadcast: (effect: ConsentRuntimeTransitionEffect) => {
      ports.push(`broadcast:${permitted(effect)}`);
      return Promise.resolve();
    },
    consentDurationMs: DAY_MS,
    idGenerator: (kind: OpenCookieIdKind) => {
      idKinds.push(kind);
      return `${kind}-${String((sequence += 1))}`;
    },
    now: () => now,
    ...runtimePolicy(options.policyVersion),
    ...(options.privacyRestrictions === undefined
      ? {}
      : { privacyRestrictions: options.privacyRestrictions }),
    receipt: (receipt: ConsentReceipt) => {
      ports.push(`receipt:${receipt.method}`);
      return Promise.resolve();
    },
    reconcile: (effect: ConsentRuntimeTransitionEffect) => {
      ports.push(`reconcile:${permitted(effect)}`);
      return Promise.resolve();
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
  return { client, idKinds, ports };
}

/** A browser whose store holds what an earlier page in it decided. */
async function browserAfter(
  decide: (client: Client) => Promise<unknown>,
  options: Omit<PageOptions, "regionProfile"> = {},
): Promise<TestBrowser> {
  const browser = testBrowser();
  const earlier = openPage(browser, { now: NOW - 60_000, ...options });
  await earlier.client.initialize();
  await decide(earlier.client);
  return browser;
}

/** The bar opens on this, read as the kernel and the vanilla mount read it. */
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
    pendingGrant:
      snapshot.pendingGrant === undefined
        ? undefined
        : {
            grantedPurposeIds: snapshot.pendingGrant.grantedPurposeIds,
            phase: snapshot.pendingGrant.phase,
          },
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

interface PagePair {
  readonly control: Page;
  readonly controlBrowser: TestBrowser;
  readonly listed: Page;
  readonly listedBrowser: TestBrowser;
}

/** The same page in two identical browsers: without the profile, then with it. */
async function withAndWithout(
  makeBrowser: () => TestBrowser,
  regionProfile: RegionProfile,
  options: Omit<PageOptions, "regionProfile"> = {},
): Promise<PagePair> {
  const controlBrowser = makeBrowser();
  const listedBrowser = makeBrowser();
  const control = openPage(controlBrowser, options);
  const listed = openPage(listedBrowser, { ...options, regionProfile });
  await control.client.initialize();
  await listed.client.initialize();
  return { control, controlBrowser, listed, listedBrowser };
}

/** The profile changed nothing: same snapshot, same port calls, same store. */
function expectToday(pair: PagePair): void {
  expect(behaviour(pair.listed.client.getSnapshot())).toEqual(
    behaviour(pair.control.client.getSnapshot()),
  );
  expect(pair.listed.ports).toEqual(pair.control.ports);
  expect([...pair.listedBrowser.entries]).toEqual([
    ...pair.controlBrowser.entries,
  ]);
}

function gpcFor(purposeId: string): ProcessingRestrictionSet {
  return {
    purposeIds: [purposeId],
    resourceIds: [],
    serviceIds: [],
    source: "gpc",
  };
}

describe("createOpenCookie with a region profile", () => {
  // Invariants 1 and 2: who the default covers. Region codes are compared
  // after ASCII upper-casing; a country code covers its subdivisions.
  describe("matching the visitor's region", () => {
    it("keeps today's first visit without a profile: blocked, and the bar prompts", async () => {
      const page = openPage(testBrowser());

      await page.client.initialize();

      const snapshot = page.client.getSnapshot();
      expect(access(snapshot)).toEqual(FIRST_VISIT);
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(prompts(snapshot)).toBe(true);
      expect(snapshot).toMatchObject({
        preferencesOpen: true,
        readiness: "ready",
        runtime: { consentEvaluation: { status: "first-visit" } },
      });
    });

    it.each([
      [
        "the visitor's region is missing",
        {
          optOutPurposeIds: PROFILE.optOutPurposeIds,
          optOutRegions: PROFILE.optOutRegions,
        },
      ],
      ['the region is empty ("")', { ...PROFILE, region: "" }],
      ['the region is malformed ("u$")', { ...PROFILE, region: "u$" }],
      ['the region is not a code ("USA")', { ...PROFILE, region: "USA" }],
      [
        'the region carries a space (" US-CA")',
        { ...PROFILE, region: " US-CA" },
      ],
      [
        // U+017F, the long s, upper-cases to "S" only outside ASCII.
        'the region matches only after non-ASCII upper-casing ("u\u017F-ca")',
        { ...PROFILE, region: "u\u017F-ca" },
      ],
      [
        'the visitor\'s "US" meets only the subdivision "US-CA"',
        { ...PROFILE, optOutRegions: ["US-CA"], region: "US" },
      ],
      [
        'the visitor\'s "US-CA" meets only another subdivision "US-NY"',
        { ...PROFILE, optOutRegions: ["US-NY"] },
      ],
      ['the visitor\'s "CA" is not listed', { ...PROFILE, region: "CA" }],
    ] as const)(
      "keeps today's first visit when %s",
      async (_case, regionProfile) => {
        const pair = await withAndWithout(testBrowser, regionProfile);

        const snapshot = pair.listed.client.getSnapshot();
        expect(access(snapshot)).toEqual(FIRST_VISIT);
        expect(prompts(snapshot)).toBe(true);
        expectToday(pair);
      },
    );

    it.each([
      ['"US-CA" in the listed country "US"', PROFILE],
      [
        'the lower-case "us-ca", upper-cased before matching',
        { ...PROFILE, region: "us-ca" },
      ],
      ['"US" in the listed "US"', { ...PROFILE, region: "US" }],
      [
        '"US-CA" in the listed subdivision "US-CA"',
        { ...PROFILE, optOutRegions: ["US-CA"] },
      ],
      [
        // A lower-case entry is valid: it matches the pattern once upper-cased.
        '"US-CA" in a list written in lower case ("us")',
        { ...PROFILE, optOutRegions: ["us"] },
      ],
      [
        '"US-CA" in a list of several regions',
        { ...PROFILE, optOutRegions: ["CA", "US"] },
      ],
      [
        '"FR-75C", a subdivision with digits, in "FR"',
        { ...PROFILE, optOutRegions: ["FR"], region: "FR-75C" },
      ],
    ] as const)("applies the default to %s", async (_case, regionProfile) => {
      const page = openPage(testBrowser(), { regionProfile });

      await page.client.initialize();

      const snapshot = page.client.getSnapshot();
      expect(access(snapshot)).toEqual(OPT_OUT_DEFAULT);
      expect(snapshot.runtime.permittedPurposeIds).toEqual([
        "advertising",
        "analytics",
      ]);
      expect(prompts(snapshot)).toBe(false);
    });
  });

  // Invariant 2: a listed region and a real empty read.
  describe("the default after a real empty read", () => {
    it("allows the profile's purposes with the opt-out-region basis, does not prompt, and stores nothing", async () => {
      const browser = testBrowser();
      const page = openPage(browser, { regionProfile: PROFILE });

      await page.client.initialize();

      const snapshot = page.client.getSnapshot();
      expect(access(snapshot)).toEqual(OPT_OUT_DEFAULT);
      expect(snapshot.runtime.permittedPurposeIds).toEqual([
        "advertising",
        "analytics",
      ]);
      expect(prompts(snapshot)).toBe(false);
      expect(snapshot).toMatchObject({
        diagnostics: [],
        grantActivation: "not-applicable",
        preferencesOpen: false,
        readiness: "ready",
      });
      // Nothing is recorded or looks saved: no record, no record identifier,
      // no receipt, no write.
      expect(snapshot.record).toBeUndefined();
      expect(snapshot.lastPersistenceStatus).toBeUndefined();
      expect(snapshot.pendingGrant).toBeUndefined();
      expect(page.idKinds).not.toContain("record");
      expect(page.ports.filter((port) => port.startsWith("receipt:"))).toEqual(
        [],
      );

      await page.client.refresh();

      expect(access(page.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);
      expect(browser.entries.size).toBe(0);
      expect(
        browser.events.filter((event) => event !== "storage:read"),
      ).toEqual([]);
    });

    it("allows only the purposes the profile names", async () => {
      const page = openPage(testBrowser(), {
        regionProfile: { ...PROFILE, optOutPurposeIds: ["analytics"] },
      });

      await page.client.initialize();

      const snapshot = page.client.getSnapshot();
      const resources = access(snapshot);
      expect(resources["analytics-script"]).toEqual({
        access: "allowed",
        basis: OPT_OUT_REGION,
      });
      expect(resources["advertising-script"]).toEqual({
        access: "blocked",
        blockReasons: expect.arrayContaining(["first-visit"]) as unknown,
      });
      expect(resources["functional-script"]).toEqual(
        FIRST_VISIT["functional-script"],
      );
      expect(snapshot.runtime.permittedPurposeIds).toEqual(["analytics"]);
    });
  });

  // Invariant 3: only a successful read of an empty store starts the default.
  describe("before or without a successful empty read", () => {
    it("keeps the snapshot before the read, and every server snapshot, blocked and prompting", async () => {
      const control = openPage(testBrowser());
      const listed = openPage(testBrowser(), { regionProfile: PROFILE });

      for (const snapshot of [
        listed.client.getSnapshot(),
        listed.client.getServerSnapshot(),
      ]) {
        expect(snapshot.readiness).toBe("uninitialized");
        expect(access(snapshot)).toEqual(FIRST_VISIT);
        expect(prompts(snapshot)).toBe(true);
      }
      expect(behaviour(listed.client.getSnapshot())).toEqual(
        behaviour(control.client.getSnapshot()),
      );

      const initialization = listed.client.initialize();
      expect(access(listed.client.getSnapshot())).toEqual(FIRST_VISIT);
      await initialization;

      // A server render never shows the default, whatever the client read.
      expect(access(listed.client.getServerSnapshot())).toEqual(FIRST_VISIT);
      expect(prompts(listed.client.getServerSnapshot())).toBe(true);
    });

    it("keeps an unreadable store blocked as today", async () => {
      const pair = await withAndWithout(() => {
        const browser = testBrowser();
        browser.blockReads = true;
        return browser;
      }, PROFILE);

      const snapshot = pair.listed.client.getSnapshot();
      expect(snapshot).toMatchObject({
        diagnostics: [
          { code: "stored-consent-invalid", reason: "read-failed" },
        ],
        readiness: "invalid",
      });
      expect(access(snapshot)).toEqual(FIRST_VISIT);
      expect(prompts(snapshot)).toBe(true);
      expectToday(pair);
    });

    it("keeps an invalid stored value blocked as today", async () => {
      const pair = await withAndWithout(
        () => testBrowser(new Map([[STORAGE_KEY, "{not json"]])),
        PROFILE,
      );

      const snapshot = pair.listed.client.getSnapshot();
      expect(snapshot).toMatchObject({
        diagnostics: [
          { code: "stored-consent-invalid", reason: "malformed-json" },
        ],
        readiness: "invalid",
      });
      expect(access(snapshot)).toEqual(FIRST_VISIT);
      expect(prompts(snapshot)).toBe(true);
      expectToday(pair);
    });

    it("does not start the default when a store unreadable at load reads empty later", async () => {
      const pair = await withAndWithout(() => {
        const browser = testBrowser();
        browser.blockReads = true;
        return browser;
      }, PROFILE);
      const readsBefore = reads(pair.listedBrowser);

      for (const { browser, page } of [
        { browser: pair.controlBrowser, page: pair.control },
        { browser: pair.listedBrowser, page: pair.listed },
      ]) {
        browser.blockReads = false;
        await page.client.adoptStoredDecision();
        await page.client.refresh();
      }

      // The re-read happened and found the store empty.
      expect(reads(pair.listedBrowser)).toBeGreaterThan(readsBefore);
      expect(pair.listedBrowser.entries.size).toBe(0);
      expect(access(pair.listed.client.getSnapshot())).toEqual(FIRST_VISIT);
      expect(pair.listed.client.getSnapshot().readiness).toBe("invalid");
      expectToday(pair);
    });
  });

  // Invariant 4: an objection, an expired grant or another policy's record
  // in the store is read as it is today, whatever the region.
  describe("a stored decision", () => {
    it.each([
      [
        "a reject-all",
        (client: Client) => client.rejectAll(),
        "analytics-script",
        "denied",
      ],
      [
        "a granular denial of analytics",
        (client: Client) => client.savePreferences(["functional"]),
        "analytics-script",
        "denied",
      ],
      [
        "a withdrawal",
        async (client: Client) => {
          await client.acceptAll();
          return client.withdrawConsent();
        },
        "analytics-script",
        "withdrawn",
      ],
    ] as const)(
      "keeps %s blocked as today",
      async (_case, decide, resourceId, reason) => {
        const stored = await browserAfter(decide);

        const pair = await withAndWithout(
          () => testBrowser(stored.entries),
          PROFILE,
        );

        const snapshot = pair.listed.client.getSnapshot();
        expect(access(snapshot)[resourceId]).toEqual({
          access: "blocked",
          blockReasons: expect.arrayContaining([reason]) as unknown,
        });
        expect(access(snapshot)["advertising-script"]).toMatchObject({
          access: "blocked",
        });
        expect(snapshot.runtime.permittedPurposeIds).not.toContain("analytics");
        expect(snapshot.runtime.permittedPurposeIds).not.toContain(
          "advertising",
        );
        expect(prompts(snapshot)).toBe(false);
        expectToday(pair);
      },
    );

    it("keeps the purpose a granular choice granted on explicit consent", async () => {
      const stored = await browserAfter((client) =>
        client.savePreferences(["functional"]),
      );

      const pair = await withAndWithout(
        () => testBrowser(stored.entries),
        PROFILE,
      );

      expect(
        access(pair.listed.client.getSnapshot())["functional-script"],
      ).toEqual({ access: "allowed", basis: "explicit-consent" });
      expectToday(pair);
    });

    it("keeps an expired grant blocked and prompting as today", async () => {
      const expired = await browserAfter((client) => client.acceptAll(), {
        now: NOW - 2 * DAY_MS,
      });

      const pair = await withAndWithout(
        () => testBrowser(expired.entries),
        PROFILE,
      );

      const snapshot = pair.listed.client.getSnapshot();
      expect(snapshot.runtime.consentEvaluation.status).toBe("expired");
      expect(access(snapshot)["analytics-script"]).toEqual({
        access: "blocked",
        blockReasons: expect.arrayContaining(["expired"]) as unknown,
      });
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(prompts(snapshot)).toBe(true);
      // The page without the profile removes the expired decision; the listed
      // page keeps it so the banner asks again.
      expect(behaviour(snapshot)).toEqual(
        behaviour(pair.control.client.getSnapshot()),
      );
      expect(pair.listed.ports).toEqual(pair.control.ports);
      await vi.waitFor(() => {
        expect([...pair.controlBrowser.entries]).toEqual([]);
      });
      expect([...pair.listedBrowser.entries]).toEqual([...expired.entries]);
    });

    it("keeps a grant stored under another policy blocked and prompting as today", async () => {
      const earlierPolicy = await browserAfter((client) => client.acceptAll(), {
        policyVersion: "policy-0",
      });

      const pair = await withAndWithout(
        () => testBrowser(earlierPolicy.entries),
        PROFILE,
      );

      const snapshot = pair.listed.client.getSnapshot();
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(
        snapshot.runtime.effectiveAccess.resources.every(
          (resource) => resource.access === "blocked",
        ),
      ).toBe(true);
      expect(prompts(snapshot)).toBe(true);
      expectToday(pair);
    });

    it("keeps a stored grant on explicit consent, never on the default", async () => {
      const granted = await browserAfter((client) => client.acceptAll());

      const pair = await withAndWithout(
        () => testBrowser(granted.entries),
        PROFILE,
      );

      expect(access(pair.listed.client.getSnapshot())).toEqual({
        "advertising-script": { access: "allowed", basis: "explicit-consent" },
        "analytics-script": { access: "allowed", basis: "explicit-consent" },
        "functional-script": { access: "allowed", basis: "explicit-consent" },
      });
      expectToday(pair);
    });
  });

  // Invariant 5: Global Privacy Control only restricts, through dependencies.
  describe("Global Privacy Control", () => {
    it.each([
      ["advertising", ["advertising-script"], ["analytics"]],
      ["analytics", ["advertising-script", "analytics-script"], []],
    ] as const)(
      "keeps %s and every purpose depending on it blocked, and adds nothing",
      async (purposeId, restrictedResourceIds, mayRemain) => {
        const page = openPage(testBrowser(), {
          privacyRestrictions: gpcFor(purposeId),
          regionProfile: PROFILE,
        });

        await page.client.initialize();

        const snapshot = page.client.getSnapshot();
        for (const resourceId of restrictedResourceIds) {
          expect(access(snapshot)[resourceId]).toEqual({
            access: "blocked",
            blockReasons: expect.arrayContaining(["privacy-signal"]) as unknown,
          });
        }
        expect(access(snapshot)["functional-script"]).toMatchObject({
          access: "blocked",
        });
        expect(
          snapshot.runtime.permittedPurposeIds.filter(
            (permitted) =>
              !(mayRemain as readonly string[]).includes(permitted),
          ),
        ).toEqual([]);
      },
    );

    it.each([
      [
        "advertising",
        ["analytics"],
        {
          "advertising-script": {
            access: "blocked",
            blockReasons: expect.arrayContaining(["privacy-signal"]) as unknown,
          },
          "analytics-script": { access: "allowed", basis: OPT_OUT_REGION },
          "functional-script": FIRST_VISIT["functional-script"],
        },
      ],
      [
        "functional",
        ["advertising", "analytics"],
        {
          "advertising-script": OPT_OUT_DEFAULT["advertising-script"],
          "analytics-script": OPT_OUT_DEFAULT["analytics-script"],
          "functional-script": {
            access: "blocked",
            blockReasons: expect.arrayContaining(["privacy-signal"]) as unknown,
          },
        },
      ],
    ] as const)(
      "keeps the default for the profile purposes that GPC for %s leaves unrestricted",
      async (purposeId, permitted, expected) => {
        const page = openPage(testBrowser(), {
          privacyRestrictions: gpcFor(purposeId),
          regionProfile: PROFILE,
        });

        await page.client.initialize();

        const snapshot = page.client.getSnapshot();
        expect(access(snapshot)).toEqual(expected);
        expect(snapshot.runtime.permittedPurposeIds).toEqual(permitted);
        expect(prompts(snapshot)).toBe(false);
      },
    );
  });

  // Invariant 6: an objection on the page wins at once and for the page.
  describe("a choice on the page", () => {
    it("narrows at once when the visitor rejects all under the default", async () => {
      const browser = testBrowser();
      const page = openPage(browser, { regionProfile: PROFILE });
      await page.client.initialize();
      expect(access(page.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);
      browser.events.length = 0;
      page.client.subscribe(() => {
        const { permittedPurposeIds } = page.client.getSnapshot().runtime;
        browser.events.push(`publish:[${permittedPurposeIds.join(",")}]`);
      });

      await expect(page.client.rejectAll()).resolves.toMatchObject({
        outcome: "committed",
      });

      // Blocked in the first publication, before the write lands.
      const publications = browser.events.filter((event) =>
        event.startsWith("publish:"),
      );
      expect(publications.length).toBeGreaterThan(0);
      expect(publications).toEqual(publications.map(() => "publish:[]"));
      expect(browser.events.indexOf("publish:[]")).toBeLessThan(
        browser.events.indexOf("storage:write"),
      );
      const snapshot = page.client.getSnapshot();
      expect(access(snapshot)).toEqual(REJECTED);
      expect(prompts(snapshot)).toBe(false);
      expect(snapshot).toMatchObject({
        lastPersistenceStatus: "confirmed",
        preferencesOpen: false,
        record: { method: "reject-all" },
      });
      expect(storedMethod(browser)).toBe("reject-all");
    });

    it("keeps the page blocked after a reject-all whose write fails, even when a re-read finds the store empty", async () => {
      const run = async (regionProfile?: RegionProfile) => {
        const browser = testBrowser();
        const page = openPage(
          browser,
          regionProfile === undefined ? {} : { regionProfile },
        );
        await page.client.initialize();
        browser.failNextWrite = true;
        const result = await page.client.rejectAll();
        return { browser, page, result };
      };
      const control = await run();
      const listed = await run(PROFILE);

      expect(listed.result).toMatchObject({
        diagnostics: [{ code: "denial-persistence-failed" }],
        outcome: "degraded",
      });
      expect(listed.browser.entries.size).toBe(0);
      expect(access(listed.page.client.getSnapshot())).toEqual(REJECTED);
      // Today's save-failure notice: the failed status keeps the panel open.
      expect(listed.page.client.getSnapshot()).toMatchObject({
        lastPersistenceStatus: "failed",
        preferencesOpen: true,
      });

      for (const { browser, page } of [control, listed]) {
        const readsBefore = reads(browser);
        await page.client.adoptStoredDecision();
        await page.client.refresh();
        await page.client.initialize();
        // The cleared store was read again on this page and held nothing.
        expect(reads(browser)).toBeGreaterThan(readsBefore);
        expect(browser.entries.size).toBe(0);
      }

      const snapshot = listed.page.client.getSnapshot();
      expect(access(snapshot)).toEqual(REJECTED);
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(snapshot).toMatchObject({
        lastPersistenceStatus: "failed",
        preferencesOpen: true,
      });
      expect(behaviour(snapshot)).toEqual(
        behaviour(control.page.client.getSnapshot()),
      );
    });

    it.each([
      [
        "before initialize is called",
        async (client: Client) => {
          const decision = client.rejectAll();
          const [result] = await Promise.all([decision, client.initialize()]);
          return result;
        },
      ],
      [
        "while initialize is in flight",
        async (client: Client) => {
          const initialization = client.initialize();
          const [result] = await Promise.all([
            client.rejectAll(),
            initialization,
          ]);
          return result;
        },
      ],
    ] as const)(
      "never shows the default when the visitor rejects all %s",
      async (_case, rejectEarly) => {
        const run = async (regionProfile?: RegionProfile) => {
          const browser = testBrowser();
          const page = openPage(
            browser,
            regionProfile === undefined ? {} : { regionProfile },
          );
          const published: string[] = [];
          page.client.subscribe(() => {
            const { permittedPurposeIds } = page.client.getSnapshot().runtime;
            published.push(permittedPurposeIds.join(","));
          });
          const result = await rejectEarly(page.client);
          return { browser, page, published, result };
        };
        const control = await run();
        const listed = await run(PROFILE);

        expect(listed.result.outcome).toBe("committed");
        expect(listed.published.length).toBeGreaterThan(0);
        expect(listed.published).toEqual(listed.published.map(() => ""));
        expect(storedMethod(listed.browser)).toBe("reject-all");
        // No port ever heard of a permitted purpose, so Consent Mode never did.
        expect(
          listed.page.ports.filter(
            (port) => !port.startsWith("receipt:") && !port.endsWith(":[]"),
          ),
        ).toEqual([]);
        expect(listed.page.ports).toEqual(control.page.ports);
        expect(behaviour(listed.page.client.getSnapshot())).toEqual(
          behaviour(control.page.client.getSnapshot()),
        );
      },
    );

    it("keeps today's conservative access after an accept-all whose write fails", async () => {
      const run = async (regionProfile?: RegionProfile) => {
        const browser = testBrowser();
        const page = openPage(
          browser,
          regionProfile === undefined ? {} : { regionProfile },
        );
        await page.client.initialize();
        browser.failNextWrite = true;
        const result = await page.client.acceptAll();
        return { page, result };
      };
      const control = await run();
      const listed = await run(PROFILE);

      expect(listed.result.outcome).toBe("pending");
      const snapshot = listed.page.client.getSnapshot();
      expect(snapshot.pendingGrant).toMatchObject({ phase: "persistence" });
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(
        snapshot.runtime.effectiveAccess.resources.every(
          (resource) => resource.access === "blocked",
        ),
      ).toBe(true);
      expect(behaviour(snapshot)).toEqual(
        behaviour(control.page.client.getSnapshot()),
      );
    });

    it("replaces the default with the preferences the visitor saves", async () => {
      const run = async (regionProfile?: RegionProfile) => {
        const browser = testBrowser();
        const page = openPage(
          browser,
          regionProfile === undefined ? {} : { regionProfile },
        );
        await page.client.initialize();
        const before = page.client.getSnapshot();
        const result = await page.client.savePreferences(["analytics"]);
        return { before, browser, page, result };
      };
      const control = await run();
      const listed = await run(PROFILE);

      expect(access(listed.before)).toEqual(OPT_OUT_DEFAULT);
      expect(listed.result.outcome).toBe("committed");
      const snapshot = listed.page.client.getSnapshot();
      expect(access(snapshot)["analytics-script"]).toEqual({
        access: "allowed",
        basis: "explicit-consent",
      });
      expect(access(snapshot)["advertising-script"]).toMatchObject({
        access: "blocked",
      });
      expect(snapshot.runtime.permittedPurposeIds).toEqual(["analytics"]);
      expect(storedMethod(listed.browser)).toBe("granular");
      expect(behaviour(snapshot)).toEqual(
        behaviour(control.page.client.getSnapshot()),
      );
    });

    it("blocks the profile's purposes at once when the visitor withdraws under the default", async () => {
      const page = openPage(testBrowser(), { regionProfile: PROFILE });
      await page.client.initialize();
      expect(access(page.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);

      await page.client.withdrawConsent();

      const snapshot = page.client.getSnapshot();
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(access(snapshot)["analytics-script"]).toMatchObject({
        access: "blocked",
      });
      expect(access(snapshot)["advertising-script"]).toMatchObject({
        access: "blocked",
      });
    });

    it("remembers a withdrawal made under the default on the next page load", async () => {
      const browser = testBrowser();
      const page = openPage(browser, { regionProfile: PROFILE });
      await page.client.initialize();
      expect(access(page.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);
      await page.client.withdrawConsent();

      const next = openPage(browser, { regionProfile: PROFILE });
      await next.client.initialize();

      const snapshot = next.client.getSnapshot();
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(access(snapshot)["analytics-script"]).toMatchObject({
        access: "blocked",
      });
      expect(access(snapshot)["advertising-script"]).toMatchObject({
        access: "blocked",
      });
    });

    it("ends the default when another tab's reject-all is adopted", async () => {
      const browser = testBrowser();
      const deciding = openPage(browser, { regionProfile: PROFILE });
      const other = openPage(browser, { regionProfile: PROFILE });
      await deciding.client.initialize();
      await other.client.initialize();
      expect(access(other.client.getSnapshot())).toEqual(OPT_OUT_DEFAULT);

      await deciding.client.rejectAll();

      await expect(other.client.adoptStoredDecision()).resolves.toBe("adopted");
      const snapshot = other.client.getSnapshot();
      expect(access(snapshot)).toEqual(REJECTED);
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
    });
  });

  // Invariant 8: a malformed profile fails when the client is created, before
  // any read, whatever the visitor's region. Entries are checked after ASCII
  // upper-casing, so a duplicate is one in any case.
  describe("creating the client", () => {
    it.each([
      [
        'a code that is not ISO 3166 ("USA")',
        { optOutPurposeIds: PROFILE.optOutPurposeIds, optOutRegions: ["USA"] },
      ],
      [
        'a one-letter code ("U")',
        { optOutPurposeIds: PROFILE.optOutPurposeIds, optOutRegions: ["U"] },
      ],
      [
        'a subdivision without its part ("US-")',
        { optOutPurposeIds: PROFILE.optOutPurposeIds, optOutRegions: ["US-"] },
      ],
      [
        'a subdivision part of four characters ("US-ABCD")',
        {
          optOutPurposeIds: PROFILE.optOutPurposeIds,
          optOutRegions: ["US-ABCD"],
        },
      ],
      [
        'an empty code ("")',
        { optOutPurposeIds: PROFILE.optOutPurposeIds, optOutRegions: [""] },
      ],
      [
        'a code that is "US" only after non-ASCII upper-casing ("u\u017F")',
        {
          optOutPurposeIds: PROFILE.optOutPurposeIds,
          optOutRegions: ["u\u017F"],
        },
      ],
      [
        "an entry that is not a string",
        {
          optOutPurposeIds: PROFILE.optOutPurposeIds,
          optOutRegions: [840 as unknown as string],
        },
      ],
      [
        "an empty region list",
        { optOutPurposeIds: PROFILE.optOutPurposeIds, optOutRegions: [] },
      ],
      [
        'a duplicate region ("US" twice)',
        {
          optOutPurposeIds: PROFILE.optOutPurposeIds,
          optOutRegions: ["US", "US"],
        },
      ],
      [
        'a duplicate region in another case ("US" and "us")',
        {
          optOutPurposeIds: PROFILE.optOutPurposeIds,
          optOutRegions: ["US", "us"],
        },
      ],
      [
        'an unknown purpose ("marketing")',
        { optOutPurposeIds: ["analytics", "marketing"], optOutRegions: ["US"] },
      ],
      [
        '"advertising" without "analytics", on which it depends',
        { optOutPurposeIds: ["advertising"], optOutRegions: ["US"] },
      ],
      [
        "an empty purpose list",
        { optOutPurposeIds: [], optOutRegions: ["US"] },
      ],
      [
        'a duplicate purpose ("analytics" twice)',
        { optOutPurposeIds: ["analytics", "analytics"], optOutRegions: ["US"] },
      ],
    ] as const)("throws a TypeError for %s", (_case, lists) => {
      for (const regionProfile of [
        { ...lists, region: "US-CA" },
        { ...lists, region: "DE" },
        lists,
      ]) {
        const browser = testBrowser();
        expect(() => openPage(browser, { regionProfile })).toThrow(TypeError);
        expect(browser.events).toEqual([]);
      }
    });
  });
});

describe("the default's effect at the site's ports", () => {
  it("hands the default's effect to broadcast and reconcile without a record", async () => {
    const browser = testBrowser();
    const calls: { readonly port: string; readonly effect: unknown }[] = [];
    const client = createOpenCookie({
      broadcast: (effect: ConsentRuntimeTransitionEffect) => {
        calls.push({ effect, port: "broadcast" });
        return Promise.resolve();
      },
      consentDurationMs: DAY_MS,
      idGenerator: (kind: OpenCookieIdKind) => `${kind}-1`,
      now: () => NOW,
      ...runtimePolicy(),
      reconcile: (effect: ConsentRuntimeTransitionEffect) => {
        calls.push({ effect, port: "reconcile" });
        return Promise.resolve();
      },
      regionProfile: PROFILE,
      store: createLocalStorageDecisionStore({
        key: STORAGE_KEY,
        schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
        storage: browser.storage,
      }),
    });

    await client.initialize();
    // The default's effect runs on the signal lane, after initialize.
    await vi.waitFor(() => {
      expect(calls).toHaveLength(2);
    });

    expect(calls.map(({ port }) => port)).toEqual(["broadcast", "reconcile"]);
    for (const { effect } of calls) {
      expect((effect as ConsentRuntimeTransitionEffect).record).toBeUndefined();
    }
  });
});
