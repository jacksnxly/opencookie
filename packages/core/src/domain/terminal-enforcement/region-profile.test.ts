import { describe, expect, it, vi } from "vitest";

import {
  resolveEffectiveAccess,
  resolveOptOutEffectiveAccess,
  resolvePermittedPurposes,
  resolveRegionOptOut,
  type AccessConsentStatus,
  type AccessPolicyResource,
  type EffectiveAccessPlan,
  type ResolveEffectiveAccessInput,
} from "./index.js";
import { resolveAllOfEffectiveAccess } from "./resolve-effective-access.js";

// The region profile's domain rule: which profiles are well formed, which
// visitors they cover, and what the opt-out default allows. Only a first
// visit takes the profile's purposes, and only as "opt-out-region".

const PURPOSES = [
  { dependsOn: [], id: "analytics" },
  { dependsOn: ["analytics"], id: "advertising" },
  { dependsOn: [], id: "functional" },
  { dependsOn: ["analytics", "functional"], id: "measurement" },
] as const;

const OPT_OUT = ["analytics", "advertising"] as const;

const RESOURCES: readonly AccessPolicyResource[] = [
  {
    access: "optional",
    id: "analytics-script",
    purposeIds: ["analytics"],
    serviceId: "metrics",
  },
  {
    access: "optional",
    id: "ads-script",
    purposeIds: ["advertising"],
    serviceId: "ads",
  },
  {
    access: "optional",
    id: "widget",
    purposeIds: ["functional"],
    serviceId: "widget",
  },
  {
    access: "optional",
    id: "joint",
    purposeIds: ["analytics", "functional"],
    serviceId: "joint",
  },
  {
    access: "optional",
    id: "container",
    purposeIds: ["functional", "analytics"],
    purposeMatch: "any",
    serviceId: "tag-manager",
  },
  {
    access: "declared-exception",
    exceptionReason: "Keeps the session secure.",
    id: "session",
    purposeIds: ["analytics"],
    serviceId: "site",
  },
];

const INVALID = new TypeError("Invalid region profile.");

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

function profile(overrides: Readonly<Record<string, unknown>> = {}): object {
  return {
    optOutPurposeIds: [...OPT_OUT],
    optOutRegions: ["US"],
    region: "US-CA",
    ...overrides,
  };
}

function input(
  status: AccessConsentStatus,
  options: {
    readonly denied?: readonly string[];
    readonly granted?: readonly string[];
    readonly restrictions?: ResolveEffectiveAccessInput["privacyRestrictions"];
  } = {},
): ResolveEffectiveAccessInput {
  return {
    consent: {
      decisions: [
        ...(options.granted ?? []).map((purposeId) => ({
          decision: "granted" as const,
          purposeId,
        })),
        ...(options.denied ?? []).map((purposeId) => ({
          decision: "denied" as const,
          purposeId,
        })),
      ],
      status,
    },
    policy: { purposes: PURPOSES, resources: RESOURCES, valid: true },
    ...(options.restrictions === undefined
      ? {}
      : { privacyRestrictions: options.restrictions }),
  };
}

function summary(plan: EffectiveAccessPlan): Record<string, string> {
  return Object.fromEntries(
    plan.resources.map((resource) => [
      resource.resourceId,
      resource.access === "allowed"
        ? resource.basis
        : resource.blockReasons.join(","),
    ]),
  );
}

describe("resolveRegionOptOut", () => {
  it("returns nothing without a profile", () => {
    expect(resolveRegionOptOut(undefined, PURPOSES)).toBeUndefined();
  });

  it("returns the profile's purposes, frozen and in its order, for a listed region", () => {
    const purposes = resolveRegionOptOut(profile(), PURPOSES);

    expect(purposes).toEqual(["analytics", "advertising"]);
    expect(Object.isFrozen(purposes)).toBe(true);
  });

  it.each([
    ["US-CA", ["US"], true],
    ["US-CA", ["US-CA"], true],
    ["us-ca", ["us"], true],
    ["US", ["US"], true],
    ["US", ["US-CA"], false],
    ["US-CA", ["US-NY"], false],
    ["CA", ["US"], false],
    ["US-CA", ["CA", "US"], true],
    ["FR-75C", ["FR"], true],
    ["AT-9", ["AT"], true],
    ["GB-ENG", ["GB-ENG"], true],
    ["USA", ["US"], false],
    ["U", ["US"], false],
    ["", ["US"], false],
    [" US", ["US"], false],
    ["US-", ["US"], false],
    ["US-ABCD", ["US"], false],
    ["uſ", ["US"], false],
    [840, ["US"], false],
  ] as const)(
    "matches the visitor %j against %j: %s",
    (region, optOutRegions, listed) => {
      expect(
        resolveRegionOptOut(profile({ optOutRegions, region }), PURPOSES),
      ).toEqual(listed ? ["analytics", "advertising"] : undefined);
    },
  );

  it("treats a visitor region that is missing or not data as unknown", () => {
    const getter = vi.fn(() => "US-CA");
    const accessor = Object.defineProperty(profile(), "region", {
      enumerable: true,
      get: getter,
    });
    const withoutRegion = {
      optOutPurposeIds: [...OPT_OUT],
      optOutRegions: ["US"],
    };
    const inherited: unknown = Object.assign(
      Object.create({ region: "US-CA" }) as object,
      withoutRegion,
    );

    for (const candidate of [withoutRegion, accessor, inherited]) {
      expect(resolveRegionOptOut(candidate, PURPOSES)).toBeUndefined();
    }
    expect(getter).not.toHaveBeenCalled();
  });

  const sparse = new Array<string>(2);
  sparse[1] = "US";
  const accessorEntry = Object.defineProperty(["US"], 0, {
    enumerable: true,
    get: () => "US",
  });

  it.each([
    ["a profile that is a string", "US"],
    ["a null profile", null],
    ["a profile that is a number", 5],
    ["a missing region list", { optOutPurposeIds: [...OPT_OUT] }],
    ["a missing purpose list", { optOutRegions: ["US"], region: "US-CA" }],
    [
      "a region list behind an accessor",
      Object.defineProperty(
        { optOutPurposeIds: [...OPT_OUT] },
        "optOutRegions",
        {
          enumerable: true,
          get: () => ["US"],
        },
      ),
    ],
    [
      "an inherited purpose list",
      Object.assign(
        Object.create({ optOutPurposeIds: [...OPT_OUT] }) as object,
        {
          optOutRegions: ["US"],
        },
      ),
    ],
    ["a region list that is not an array", profile({ optOutRegions: "US" })],
    ["a sparse region list", profile({ optOutRegions: sparse })],
    [
      "a region entry behind an accessor",
      profile({ optOutRegions: accessorEntry }),
    ],
    ['a region entry "USA"', profile({ optOutRegions: ["USA"] })],
    ["a region entry that is a number", profile({ optOutRegions: [840] })],
    ['a region entry "uſ"', profile({ optOutRegions: ["uſ"] })],
    ["an empty region list", profile({ optOutRegions: [] })],
    ['"US" and "us" in one list', profile({ optOutRegions: ["US", "us"] })],
    ["an empty purpose list", profile({ optOutPurposeIds: [] })],
    [
      "an unknown purpose",
      profile({ optOutPurposeIds: ["analytics", "marketing"] }),
    ],
    [
      "a purpose id that is not a string",
      profile({ optOutPurposeIds: ["analytics", 1] }),
    ],
    [
      "a duplicate purpose",
      profile({ optOutPurposeIds: ["analytics", "analytics"] }),
    ],
    [
      "a purpose without the purpose it depends on",
      profile({ optOutPurposeIds: ["advertising"] }),
    ],
    [
      "one purpose of several without the purpose it depends on",
      profile({ optOutPurposeIds: ["functional", "advertising"] }),
    ],
    [
      "a purpose with one of its two dependencies",
      profile({ optOutPurposeIds: ["analytics", "measurement"] }),
    ],
  ] as const)("throws its TypeError for %s", (_case, candidate) => {
    for (const region of ["US-CA", "DE", undefined]) {
      const withRegion =
        typeof candidate === "object" && candidate !== null
          ? Object.defineProperties(
              Object.create(
                Object.getPrototypeOf(candidate) as object,
              ) as object,
              {
                ...Object.getOwnPropertyDescriptors(candidate),
                region: { enumerable: true, value: region, writable: true },
              },
            )
          : candidate;
      const error = thrownBy(() => resolveRegionOptOut(withRegion, PURPOSES));

      expect(error).toBeInstanceOf(TypeError);
      expect(error).toEqual(INVALID);
    }
  });

  it("accepts a purpose with every dependency listed", () => {
    expect(
      resolveRegionOptOut(
        profile({
          optOutPurposeIds: ["measurement", "functional", "analytics"],
        }),
        PURPOSES,
      ),
    ).toEqual(["measurement", "functional", "analytics"]);
  });
});

describe("resolveOptOutEffectiveAccess", () => {
  it("allows the profile's purposes on a first visit as opt-out-region, and nothing else", () => {
    expect(
      summary(resolveOptOutEffectiveAccess(input("first-visit"), OPT_OUT)),
    ).toEqual({
      "ads-script": "opt-out-region",
      "analytics-script": "opt-out-region",
      container: "opt-out-region",
      joint: "first-visit",
      session: "declared-exception",
      widget: "first-visit",
    });
    expect(resolvePermittedPurposes(input("first-visit"), OPT_OUT)).toEqual([
      "analytics",
      "advertising",
    ]);
  });

  it("keeps today's first visit without a profile", () => {
    const today = resolveEffectiveAccess(input("first-visit"));

    expect(resolveOptOutEffectiveAccess(input("first-visit"))).toEqual(today);
    expect(summary(today)).toMatchObject({
      "analytics-script": "first-visit",
      container: "first-visit",
    });
    expect(resolvePermittedPurposes(input("first-visit"))).toEqual([]);
  });

  it.each(["active", "expired", "requires-reconsent", "withdrawn"] as const)(
    "ignores the profile once consent is %s",
    (status) => {
      const decided = input(status, {
        denied: ["analytics", "advertising"],
        granted: ["functional"],
      });

      expect(resolveOptOutEffectiveAccess(decided, OPT_OUT)).toEqual(
        resolveEffectiveAccess(decided),
      );
      expect(resolvePermittedPurposes(decided, OPT_OUT)).toEqual(
        resolvePermittedPurposes(decided),
      );
      expect(
        summary(resolveOptOutEffectiveAccess(decided, OPT_OUT))[
          "analytics-script"
        ],
      ).not.toBe("opt-out-region");
    },
  );

  it("never adds a purpose that a privacy signal restricts, nor its dependants", () => {
    const restricted = input("first-visit", {
      restrictions: {
        purposeIds: ["analytics"],
        resourceIds: [],
        serviceIds: [],
        source: "gpc",
      },
    });

    // The profile only drops "first-visit" from what the signal blocks;
    // everything else, a declared exception included, is today's plan.
    expect(summary(resolveOptOutEffectiveAccess(restricted, OPT_OUT))).toEqual({
      ...summary(resolveEffectiveAccess(restricted)),
      "ads-script": "privacy-signal",
      "analytics-script": "privacy-signal",
    });
    expect(resolvePermittedPurposes(restricted, OPT_OUT)).toEqual([]);
  });

  it("asks every purpose of an all-of resource under the compact rule", () => {
    expect(
      summary(resolveAllOfEffectiveAccess(input("first-visit"), OPT_OUT)),
    ).toMatchObject({
      "analytics-script": "opt-out-region",
      container: "first-visit",
      joint: "first-visit",
    });
    expect(
      summary(
        resolveAllOfEffectiveAccess(input("first-visit"), [
          "analytics",
          "functional",
        ]),
      ),
    ).toMatchObject({ container: "opt-out-region", joint: "opt-out-region" });
  });
});
