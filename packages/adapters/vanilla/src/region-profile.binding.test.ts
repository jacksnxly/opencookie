import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentRuntimeTransitionEffect,
  type OpenCookie,
  type OpenCookieOptions,
  type OpenCookiePortContext,
  type RegionProfileOptions,
} from "@opencookie-dev/core";
import {
  resolveGpcRestrictions,
  resolveGpcSignal,
} from "@opencookie-dev/core/domain";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createOpenCookieBrowserBinding,
  type OpenCookieBrowserClientPorts,
} from "./index.js";

// The browser binding under a region profile (owner's rule, 2026-12-01). The
// binding takes no core options of its own: the site's createClient builds
// the client with createOpenCookie, so the profile reaches core there and
// the binding hands that client on as it is. Losing the browser mount
// corrects only a physical grant: requiresPhysicalGrant stays keyed on
// "explicit-consent", so the default, which nobody stored, is never turned
// into a stored reject-all.

const NOW = 1_700_000_000_000;
const STORAGE_KEY = "opencookie.binding.region";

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

const settle = async (turns = 3) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

function deferred<Value = undefined>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function sitePolicy() {
  const defined = definePolicy({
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
  });
  if (!defined.ok) throw new Error("The test policy must be valid.");
  const resources = defineResourcePolicy({
    policy: defined.policy,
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
    ],
    services: [{ id: "ads" }, { id: "metrics" }],
  });
  if (!resources.ok) throw new Error("The test resources must be valid.");
  return {
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: defined.policy,
      policyVersion: "policy-1",
    }),
    resourcePolicy: resources.resourcePolicy,
  };
}

/** The options a site's createClient passes to createOpenCookie. */
function clientOptions(
  ports: OpenCookieBrowserClientPorts,
  reconcile: OpenCookieOptions["reconcile"],
  regionProfile?: RegionProfileOptions,
  extra: Partial<OpenCookieOptions> = {},
): OpenCookieOptions {
  return {
    consentDurationMs: 86_400_000,
    idGenerator: ports.idGenerator,
    now: ports.now,
    ...sitePolicy(),
    ...(reconcile === undefined ? {} : { reconcile }),
    ...(regionProfile === undefined ? {} : { regionProfile }),
    store: createLocalStorageDecisionStore({
      key: STORAGE_KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: ports.storage,
    }),
    ...extra,
  };
}

/**
 * A site that builds its client in createClient. When `hold` matches an
 * effect, the site's reconcile port waits with it until `release`, then
 * hands it to the binding and records how the binding's port settled.
 */
function site(
  regionProfile?: RegionProfileOptions,
  hold?: (effect: ConsentRuntimeTransitionEffect) => boolean,
  extra?: Partial<OpenCookieOptions>,
) {
  const effects: ConsentRuntimeTransitionEffect[] = [];
  const held = deferred<ConsentRuntimeTransitionEffect>();
  const release = deferred();
  const portOutcome = deferred<unknown>();
  let holding = hold;
  let captured: OpenCookieBrowserClientPorts | undefined;
  let client: OpenCookie | undefined;
  const binding = createOpenCookieBrowserBinding({
    createClient: (ports) => {
      captured = ports;
      client = createOpenCookie(
        clientOptions(
          ports,
          async (effect, context) => {
            effects.push(effect);
            if (holding?.(effect) !== true) {
              await ports.reconcile(effect, context);
              return;
            }
            holding = undefined;
            held.resolve(effect);
            await release.promise;
            try {
              await ports.reconcile(effect, context);
              portOutcome.resolve("resolved");
            } catch (error) {
              portOutcome.resolve(error);
              throw error;
            }
          },
          regionProfile,
          extra,
        ),
      );
      return client;
    },
    now: () => NOW,
  });
  if (client === undefined || captured === undefined) {
    throw new Error("The binding must build the site's client.");
  }
  const ports = captured;
  return {
    binding,
    client,
    effects,
    held: held.promise,
    portOutcome: portOutcome.promise,
    ports,
    release: () => {
      release.resolve(undefined);
    },
  };
}

function openPage() {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = SCRIPTS;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  cleanups.push(() => {
    window.close();
  });
  return { document: window.document as unknown as Document, window };
}

/** The declared resources this page runs now. */
function active(document: Document): string[] {
  return [
    ...document.querySelectorAll<HTMLScriptElement>(
      "script[data-oc-active-resource]",
    ),
  ]
    .map((script) => script.dataset["ocActiveResource"] ?? "")
    .sort();
}

function analyticsAccess(plan: {
  readonly resources: readonly {
    readonly access: string;
    readonly basis?: string;
    readonly resourceId: string;
  }[];
}): string {
  const resource = plan.resources.find(
    ({ resourceId }) => resourceId === "analytics-script",
  );
  return resource?.access === "allowed"
    ? `allowed:${String(resource.basis)}`
    : "blocked";
}

/** What createOpenCookie itself throws for the profile. */
function coreRefusal(regionProfile: RegionProfileOptions): unknown {
  const entries = new Map<string, string>();
  try {
    createOpenCookie(
      clientOptions(
        {
          idGenerator: (kind) => `${kind}-1`,
          now: () => NOW,
          reconcile: () => Promise.resolve(),
          storage: {
            getItem: (key) => entries.get(key) ?? null,
            removeItem: (key) => {
              entries.delete(key);
            },
            setItem: (key, value) => {
              entries.set(key, value);
            },
          },
        },
        undefined,
        regionProfile,
      ),
    );
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("createOpenCookieBrowserBinding under a region profile", () => {
  // Behaviour 1.
  it("runs the profile's purpose when the site's createClient passes regionProfile to createOpenCookie", async () => {
    const { binding, client } = site(PROFILE);
    const page = openPage();

    const mounted = binding.mount({ document: page.document });
    cleanups.push(() => {
      mounted.destroy();
    });
    await mounted.ready;
    await settle();

    expect(active(page.document)).toEqual(["analytics-script"]);
    expect(analyticsAccess(client.getSnapshot().runtime.effectiveAccess)).toBe(
      "allowed:opt-out-region",
    );
    expect(page.document.querySelector(".oc-bar")).toBeNull();
    expect(
      page.document.querySelector('[data-oc-action="open"]'),
    ).not.toBeNull();
    expect(page.window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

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
    "refuses %s with core's TypeError when the binding is created, before anything mounts",
    (_case, regionProfile) => {
      const expected = coreRefusal(regionProfile);
      expect(expected).toBeInstanceOf(TypeError);
      const page = openPage();

      let thrown: unknown;
      try {
        site(regionProfile);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(TypeError);
      expect((thrown as Error).message).toBe((expected as Error).message);
      expect(page.document.querySelector("[data-oc-root]")).toBeNull();
      expect(page.window.localStorage.length).toBe(0);
    },
  );

  // Behaviour 8.
  describe("losing the browser mount", () => {
    it("stores no reject-all when the default's effect reaches the binding after its only mount is gone", async () => {
      const fixture = site(PROFILE, (effect) => effect.record === undefined);
      const page = openPage();
      const mounted = fixture.binding.mount({ document: page.document });

      const effect = await fixture.held;
      await mounted.ready;
      // The default reaches the ports as one effect, without a record.
      expect(analyticsAccess(effect.runtime.effectiveAccess)).toBe(
        "allowed:opt-out-region",
      );
      mounted.destroy();
      fixture.release();

      expect(await fixture.portOutcome).toBe("resolved");
      await settle();
      expect(page.window.localStorage.getItem(STORAGE_KEY)).toBeNull();
      expect(fixture.client.getSnapshot().record).toBeUndefined();
      expect(
        fixture.effects.map((reconciled) => reconciled.record?.method),
      ).not.toContain("reject-all");
    });

    it("asks for no correction for the default's effect even when a port context comes with it", async () => {
      const fixture = site(PROFILE);
      const page = openPage();
      const mounted = fixture.binding.mount({ document: page.document });
      await mounted.ready;
      await vi.waitFor(() => {
        expect(fixture.effects).toHaveLength(1);
      });
      const [defaultEffect] = fixture.effects;
      if (defaultEffect === undefined) throw new Error("No default effect.");
      mounted.destroy();
      // Core sends the default's effect without a context. A context here
      // stands in for any effect whose only allowed access is the default's:
      // with one, a grant keyed on more than "explicit-consent" would be
      // corrected with a stored reject-all.
      const context = {
        rejectAll: vi.fn<OpenCookiePortContext["rejectAll"]>(() =>
          Promise.reject(new Error("No correction was due.")),
        ),
        withdrawConsent: vi.fn<OpenCookiePortContext["withdrawConsent"]>(() =>
          Promise.reject(new Error("No correction was due.")),
        ),
      } satisfies OpenCookiePortContext;

      await expect(
        fixture.ports.reconcile(defaultEffect, context),
      ).resolves.toBeUndefined();

      expect(context.rejectAll).not.toHaveBeenCalled();
      expect(context.withdrawConsent).not.toHaveBeenCalled();
      expect(page.window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    });

    it("stores the reject-all correction for an explicit grant whose mount is lost, with or without the profile, as today", async () => {
      const lostGrant = async (regionProfile?: RegionProfileOptions) => {
        const fixture = site(
          regionProfile,
          (effect) => effect.record?.method === "granular",
        );
        const page = openPage();
        const mounted = fixture.binding.mount({ document: page.document });
        await mounted.ready;
        await settle();

        const grant = fixture.client.savePreferences(["analytics"]);
        await fixture.held;
        mounted.destroy();
        fixture.release();
        await Promise.allSettled([grant]);
        await settle();

        return {
          port: await fixture.portOutcome,
          // The decisions the ports heard; the default's effect has none.
          reconciled: fixture.effects.flatMap((reconciled) =>
            reconciled.record === undefined ? [] : [reconciled.record.method],
          ),
          record: fixture.client.getSnapshot().record?.method,
          stored: page.window.localStorage.getItem(STORAGE_KEY) !== null,
        };
      };

      const today = await lostGrant();
      const listed = await lostGrant(PROFILE);

      expect(today).toMatchObject({
        port: "resolved",
        record: "reject-all",
        stored: true,
      });
      expect(today.reconciled).toContain("reject-all");
      expect(listed).toEqual(today);
    });
  });

  it("keeps a stored Reject all when the site initializes before it mounts", async () => {
    // A Reject all stored by an earlier page, in the page's own localStorage.
    const earlier = site();
    const earlierPage = openPage();
    const earlierMount = earlier.binding.mount({
      document: earlierPage.document,
    });
    await earlierMount.ready;
    await earlier.client.rejectAll();
    const stored = earlierPage.window.localStorage.getItem(STORAGE_KEY);
    earlierMount.destroy();
    expect(stored).not.toBeNull();

    const navigationId = "https://shop.example.test/";
    const privacyRestrictions = resolveGpcRestrictions({
      resolution: resolveGpcSignal({ navigationId, observations: [] }),
      whenEnabled: { purposeIds: PROFILE.optOutPurposeIds },
    });
    const { binding, client } = site(PROFILE, undefined, {
      // The site's own ids: only the browser's ports wait for the mount.
      idGenerator: (kind) => `${kind}-site`,
      privacyRestrictions,
    });
    const page = openPage();
    page.window.localStorage.setItem(STORAGE_KEY, stored ?? "");

    // A React child's effect runs before the root's mount effect.
    await client.initialize();
    const mounted = binding.mount({ document: page.document });
    cleanups.push(() => {
      mounted.destroy();
    });
    await mounted.ready;
    await settle();

    expect(active(page.document)).toEqual([]);
    expect(
      client
        .getSnapshot()
        .runtime.effectiveAccess.resources.filter(
          (resource) =>
            resource.access === "allowed" &&
            resource.basis === "opt-out-region",
        ),
    ).toEqual([]);
    expect(page.window.localStorage.getItem(STORAGE_KEY)).toBe(stored);
  });
});
