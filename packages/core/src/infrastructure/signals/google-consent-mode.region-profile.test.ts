import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type AllowedResourceAccess,
  type ConsentRuntimeTransitionEffect,
  type OpenCookieIdKind,
  type OpenCookieOptions,
  type ProcessingRestrictionSet,
  type StorageLike,
} from "../../index.js";
import {
  createGoogleConsentModeBroadcaster,
  projectGoogleConsentModeState,
  type GoogleConsentModeCall,
  type GoogleConsentModeResourceMapping,
} from "../../infrastructure.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// Consent Mode under a region profile (owner's rule, 2026-12-01). The denied
// default still goes first. A signal is granted only in an update after the
// read, and only while every resource mapped to it is allowed on explicit
// consent or by the opt-out-region default; Global Privacy Control for a
// purpose keeps its signals denied. The broadcaster is wired as the vanilla
// bootstrap wires it: each effect the client broadcasts becomes one update.

type RegionProfile = NonNullable<OpenCookieOptions["regionProfile"]>;

const NOW = 1_700_000_000_000;

const PROFILE: RegionProfile = {
  optOutPurposeIds: ["analytics", "advertising"],
  optOutRegions: ["US"],
  region: "US-CA",
};

const MAPPING: GoogleConsentModeResourceMapping = {
  adPersonalizationResourceIds: ["advertising-script"],
  adStorageResourceIds: ["advertising-script"],
  adUserDataResourceIds: ["advertising-script"],
  analyticsStorageResourceIds: ["analytics-script"],
};

const DENIED = {
  ad_personalization: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  analytics_storage: "denied",
} as const;

function runtimePolicy() {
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
    catalogueRevision: "catalogue-1",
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

interface ConsentModePageOptions {
  readonly privacyRestrictions?: ProcessingRestrictionSet;
  readonly regionProfile?: RegionProfile;
  readonly unreadable?: boolean;
}

/** A first visit with the denied default sent before the client exists. */
function consentModePage(options: ConsentModePageOptions = {}) {
  const calls: GoogleConsentModeCall[] = [];
  const timeline: string[] = [];
  const entries = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => {
      timeline.push("storage:read");
      if (options.unreadable === true) throw new Error("Storage is blocked.");
      return entries.get(key) ?? null;
    },
    removeItem: (key) => {
      timeline.push("storage:remove");
      entries.delete(key);
    },
    setItem: (key, value) => {
      timeline.push("storage:write");
      entries.set(key, value);
    },
  };
  const broadcaster = createGoogleConsentModeBroadcaster({
    command: (...call) => {
      calls.push(call);
      timeline.push(`consent:${call[1]}`);
    },
  });
  if (broadcaster.establishDeniedDefaults().status !== "sent") {
    throw new Error("Consent Mode defaults must be sent.");
  }
  let sequence = 0;
  const shared = {
    broadcast: (effect: ConsentRuntimeTransitionEffect) => {
      const result = broadcaster.update(
        projectGoogleConsentModeState(effect.runtime.effectiveAccess, MAPPING),
      );
      return result.status === "sent"
        ? Promise.resolve()
        : Promise.reject(new Error(`Consent Mode update ${result.status}.`));
    },
    consentDurationMs: 86_400_000,
    idGenerator: (kind: OpenCookieIdKind) =>
      `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
    ...runtimePolicy(),
    ...(options.privacyRestrictions === undefined
      ? {}
      : { privacyRestrictions: options.privacyRestrictions }),
    store: createLocalStorageDecisionStore({
      key: "opencookie.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage,
    }),
  } satisfies OpenCookieOptions;
  const client =
    options.regionProfile === undefined
      ? createOpenCookie(shared)
      : createOpenCookie({ ...shared, regionProfile: options.regionProfile });
  return { calls, client, timeline };
}

/** Lets any signal work the read started finish before the log is read. */
function settled(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function gpcFor(purposeId: string): ProcessingRestrictionSet {
  return {
    purposeIds: [purposeId],
    resourceIds: [],
    serviceIds: [],
    source: "gpc",
  };
}

function allowed(
  resourceId: string,
  basis: AllowedResourceAccess["basis"],
): AllowedResourceAccess {
  return {
    access: "allowed",
    basis,
    blockReasons: [],
    resourceId,
    serviceId: "metrics",
  };
}

describe("Google Consent Mode under a region profile", () => {
  it("grants a signal whose mapped resources are all allowed on consent or by the opt-out-region default", () => {
    expect(
      projectGoogleConsentModeState(
        {
          resources: [
            allowed("default-script", "opt-out-region"),
            allowed("consented-script", "explicit-consent"),
            allowed("exception-script", "declared-exception"),
          ],
        },
        {
          adPersonalizationResourceIds: ["default-script", "exception-script"],
          adStorageResourceIds: ["default-script", "consented-script"],
          adUserDataResourceIds: ["exception-script"],
          analyticsStorageResourceIds: ["default-script"],
        },
      ),
    ).toEqual({
      adPersonalization: "denied",
      adStorage: "granted",
      adUserData: "denied",
      analyticsStorage: "granted",
    });
  });

  it("grants the default's signals in an update after the denied default and the read", async () => {
    const page = consentModePage({ regionProfile: PROFILE });
    expect(page.calls).toEqual([["consent", "default", DENIED]]);

    await page.client.initialize();
    await settled();

    expect(page.calls).toEqual([
      ["consent", "default", DENIED],
      [
        "consent",
        "update",
        {
          ad_personalization: "granted",
          ad_storage: "granted",
          ad_user_data: "granted",
          analytics_storage: "granted",
        },
      ],
    ]);
    expect(page.timeline.indexOf("storage:read")).toBeGreaterThan(
      page.timeline.indexOf("consent:default"),
    );
    expect(page.timeline.indexOf("consent:update")).toBeGreaterThan(
      page.timeline.indexOf("storage:read"),
    );
  });

  it("keeps the ad signals denied while Global Privacy Control restricts advertising", async () => {
    const page = consentModePage({
      privacyRestrictions: gpcFor("advertising"),
      regionProfile: PROFILE,
    });

    await page.client.initialize();
    await settled();

    expect(page.calls).toEqual([
      ["consent", "default", DENIED],
      ["consent", "update", { ...DENIED, analytics_storage: "granted" }],
    ]);
  });

  it("grants no signal while Global Privacy Control restricts analytics, on which advertising depends", async () => {
    const page = consentModePage({
      privacyRestrictions: gpcFor("analytics"),
      regionProfile: PROFILE,
    });

    await page.client.initialize();
    await settled();

    expect(page.calls[0]).toEqual(["consent", "default", DENIED]);
    for (const [, , payload] of page.calls) {
      expect(payload).toEqual(DENIED);
    }
  });

  it("denies the default's signals again in an update when the visitor rejects all", async () => {
    const page = consentModePage({ regionProfile: PROFILE });
    await page.client.initialize();
    await settled();
    expect(page.calls.at(-1)).toMatchObject([
      "consent",
      "update",
      { analytics_storage: "granted" },
    ]);

    await page.client.rejectAll();
    await settled();

    expect(page.calls.at(-1)).toEqual(["consent", "update", DENIED]);
  });

  it.each([
    ["without a profile", {}],
    [
      "in a region the profile does not list",
      { regionProfile: { ...PROFILE, region: "DE" } },
    ],
    [
      "when the store cannot be read in a listed region",
      { regionProfile: PROFILE, unreadable: true },
    ],
  ] as const)(
    "sends nothing but the denied default on a first visit %s",
    async (_case, options) => {
      const page = consentModePage(options);

      await page.client.initialize();
      await settled();

      expect(page.calls).toEqual([["consent", "default", DENIED]]);
    },
  );
});
