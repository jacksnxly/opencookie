import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  resolveGpcRestrictions,
  resolveGpcSignal,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import {
  createOpenCookie,
  type DecisionStore,
  type PersistedConsentState,
  type ProcessingRestrictionSet,
  type RegionProfileOptions,
} from "../../index.js";
import { createConsentCookieReader } from "../../server.js";

// For the same region profile, the same visitor region and a browser whose
// store holds nothing, a server permits exactly what the browser runtime
// permits after its first read: the same purposes, the same prompt. The
// browser learns Global Privacy Control from navigator.globalPrivacyControl
// and the server from the request's Sec-GPC header; for the same purposes
// the two signals restrict the same.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const purpose = (
  id: string,
  dependsOn?: readonly string[],
): PolicyPurposeDefinition => ({
  dataCategoryIds: ["usage-event"],
  ...(dependsOn === undefined ? {} : { dependsOn }),
  disclosure: `${id} disclosure.`,
  id,
  label: id,
  operationIds: ["aggregate-measurement"],
  providerIds: ["site-operator"],
  recipientIds: ["site-operator"],
  retentionIds: ["session"],
});

// "sharing" needs "analytics", and "resale" needs "sharing".
const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "aggregate-measurement" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    purpose("analytics"),
    purpose("sharing", ["analytics"]),
    purpose("resale", ["sharing"]),
    purpose("advertising"),
    purpose("functional"),
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "session" }],
};

/** The browser's policy snapshot and resource policy, from POLICY. */
function browserPolicy() {
  const defined = definePolicy(POLICY);
  if (!defined.ok) throw new Error("Test policy must be valid.");
  const resources = defineResourcePolicy({
    policy: defined.policy,
    resources: [],
    services: [],
  });
  if (!resources.ok) throw new Error("Test resources must be valid.");
  return {
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: defined.policy,
      policyVersion: "policy-1",
    }),
    resourcePolicy: resources.resourcePolicy,
  };
}

const { policySnapshot: POLICY_SNAPSHOT, resourcePolicy: RESOURCE_POLICY } =
  browserPolicy();

// The same policy as `opencookie policy install --out <file>.json` writes it.
const INSTALLED = {
  catalogueDigest: POLICY_SNAPSHOT.catalogueDigest,
  catalogueRevision: POLICY_SNAPSHOT.catalogueRevision,
  decisionSurfaceDigest: POLICY_SNAPSHOT.decisionSurfaceDigest,
  policy: POLICY,
  policyVersion: POLICY_SNAPSHOT.policyVersion,
};

type ProfileLists = Omit<RegionProfileOptions, "region">;

/** A browser store that holds nothing yet: its first read is a real empty read. */
function emptyStore(): DecisionStore {
  let state: PersistedConsentState | null = null;
  return {
    clear: () => {
      state = null;
      return Promise.resolve();
    },
    clearIfCurrent: () => {
      state = null;
      return Promise.resolve("cleared" as const);
    },
    compareAndSet: (_expected, candidate) => {
      state = candidate;
      return Promise.resolve({ status: "written" as const });
    },
    read: () =>
      Promise.resolve(
        state === null
          ? { status: "missing" as const }
          : { state, status: "stored" as const },
      ),
  };
}

/**
 * What the vanilla bootstrap's globalPrivacyControl option makes of
 * navigator.globalPrivacyControl === true: one browser observation,
 * resolved by the domain, restricting the purposes the site named.
 */
function navigatorSignal(
  purposeIds: readonly string[],
): ProcessingRestrictionSet {
  const navigationId = "https://shop.example/";
  return resolveGpcRestrictions({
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
    whenEnabled: { purposeIds },
  });
}

/** How a site configures Global Privacy Control, and whether it is on. */
interface Signal {
  /** The purposes the site names for the signal; none: the option is absent. */
  readonly purposeIds?: readonly string[];
  /** navigator.globalPrivacyControl in the browser, Sec-GPC: 1 on the server. */
  readonly on: boolean;
}

const SIGNALS: readonly Signal[] = [
  // A profile requires the signal wired for each of its purposes, so only
  // the signals that cover the profile are compared.
  ...[
    ["analytics"],
    ["sharing"],
    ["advertising"],
    ["functional"],
    ["advertising", "analytics"],
    ["sharing", "analytics"],
    ["sharing", "analytics", "resale", "advertising"],
  ].flatMap((purposeIds) => [
    { on: false, purposeIds },
    { on: true, purposeIds },
  ]),
];

const PROFILE_PURPOSES: readonly (readonly string[])[] = [
  ["sharing", "analytics", "resale", "advertising"],
  ["advertising"],
  ["sharing", "analytics"],
];

/** The browser runtime's first visit after its empty read. */
async function inTheBrowser(
  lists: ProfileLists,
  region: string | undefined,
  signal: Signal,
) {
  let sequence = 0;
  const restrictions =
    signal.on && signal.purposeIds !== undefined
      ? { privacyRestrictions: navigatorSignal(signal.purposeIds) }
      : {};
  const client = createOpenCookie({
    consentDurationMs: 180 * DAY,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
    policySnapshot: POLICY_SNAPSHOT,
    ...restrictions,
    regionProfile: { ...lists, ...(region === undefined ? {} : { region }) },
    resourcePolicy: RESOURCE_POLICY,
    store: emptyStore(),
  });

  await client.initialize();

  const snapshot = client.getSnapshot();
  expect(snapshot.readiness).toBe("ready");
  return {
    permittedPurposeIds: snapshot.runtime.permittedPurposeIds,
    prompt:
      snapshot.runtime.policyReconciliation?.prompt ??
      snapshot.runtime.consentEvaluation.prompt,
    status: snapshot.runtime.consentEvaluation.status,
  };
}

/** The server's read of a request that carries no decision cookie. */
function onTheServer(
  lists: ProfileLists,
  region: string | undefined,
  signal: Signal,
) {
  const reader = createConsentCookieReader({
    ...(signal.purposeIds === undefined
      ? {}
      : { globalPrivacyControl: { purposeIds: signal.purposeIds } }),
    installedPolicy: INSTALLED,
    regionProfile: lists,
  });
  const read = reader.read(undefined, {
    now: NOW,
    region,
    secGpc: signal.on ? "1" : undefined,
  });
  return {
    permittedPurposeIds: read.permittedPurposeIds,
    prompt: read.prompt,
    status: read.status,
  };
}

describe("the server reader and the browser runtime under one region profile", () => {
  it.each([
    ["a subdivision of a listed country", ["US"], "US-CA", true],
    ["a listed subdivision", ["US-CA"], "US-CA", true],
    ["a listed country", ["CA", "US"], "US", true],
    ["a lower-case region and list", ["us-ca"], "us-ca", true],
    ["a country of which only a subdivision is listed", ["US-CA"], "US", false],
    ["an unlisted region", ["US"], "DE", false],
    ["a region that is not a code", ["US"], "USA", false],
    ["an empty region", ["US"], "", false],
    ["no region", ["US"], undefined, false],
  ] as const)(
    "permit the same purposes for %s, with and without Global Privacy Control",
    async (_case, optOutRegions, region, listedRegion) => {
      for (const optOutPurposeIds of PROFILE_PURPOSES) {
        const lists = { optOutPurposeIds, optOutRegions };
        for (const signal of SIGNALS) {
          if (
            !optOutPurposeIds.every((id) => signal.purposeIds?.includes(id))
          ) {
            continue;
          }
          const browser = await inTheBrowser(lists, region, signal);
          const label = JSON.stringify({ optOutPurposeIds, signal });

          expect(onTheServer(lists, region, signal), label).toEqual(browser);
          if (!signal.on) {
            // Without a restriction the browser permits the whole profile
            // in a listed region and nothing elsewhere, so the comparison
            // above is never between two empty reads alone.
            expect(browser.permittedPurposeIds, label).toEqual(
              listedRegion
                ? POLICY_SNAPSHOT.policy.purposes
                    .map(({ id }) => id)
                    .filter((id) => optOutPurposeIds.includes(id))
                : [],
            );
            expect(browser.prompt, label).toBe(!listedRegion);
          }
        }
      }
    },
  );
});
