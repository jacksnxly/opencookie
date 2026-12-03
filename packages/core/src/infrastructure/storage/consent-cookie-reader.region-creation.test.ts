import { describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import type { RegionProfileOptions } from "../../index.js";
import {
  createConsentCookieReader,
  type ConsentCookieReaderOptions,
  type ConsentCookieReadOptions,
  type ConsentCookieReadResult,
} from "../../server.js";

// A reader takes the site's region profile once, at creation, and checks it
// against the installed policy's purposes exactly as the browser runtime
// does: a malformed profile throws core's TypeError before any request. The
// visitor's region comes with each read, so a region given here is ignored.

const NOW = 1_800_000_000_000;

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

function installed() {
  const defined = definePolicy(POLICY);
  if (!defined.ok) throw new Error("Test policy must be valid.");
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: defined.policy,
    policyVersion: "policy-1",
  });
  return {
    catalogueDigest: snapshot.catalogueDigest,
    catalogueRevision: "catalogue-1",
    decisionSurfaceDigest: snapshot.decisionSurfaceDigest,
    policy: POLICY,
    policyVersion: "policy-1",
  };
}

const INSTALLED = installed();

/** The error core's region profile check throws, word for word. */
const INVALID = new TypeError("Invalid region profile.");

const VALID = { optOutPurposeIds: ["analytics"], optOutRegions: ["US"] };

/** Global Privacy Control wired to VALID's purpose, which a profile requires. */
const GPC = { purposeIds: ["analytics"] };

/** VALID's default: the one purpose it names, and no prompt. */
const ANALYTICS_DEFAULT = {
  permittedPurposeIds: ["analytics"],
  prompt: false,
  status: "first-visit",
} as const;

/** Today's first visit: nothing permitted until the visitor decides. */
const FIRST_VISIT = {
  permittedPurposeIds: [],
  prompt: true,
  status: "first-visit",
} as const;

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** Creates a reader from options the type would not accept. */
const create = (options: unknown) =>
  createConsentCookieReader(options as never);

describe("creating a reader with a region profile", () => {
  it.each([
    ["one country and one purpose", VALID, "US-CA", ["analytics"]],
    [
      "lower-case and subdivision codes, and a purpose chain with its dependencies",
      {
        optOutPurposeIds: ["resale", "sharing", "analytics"],
        optOutRegions: ["us", "FR-75C", "GB-ENG"],
      },
      "fr-75c",
      ["analytics", "resale", "sharing"],
    ],
    [
      "purposes without dependencies, listed out of policy order",
      {
        optOutPurposeIds: ["functional", "advertising"],
        optOutRegions: ["AT-9", "US-CA"],
      },
      "AT-9",
      ["advertising", "functional"],
    ],
  ] as const)(
    "accepts a profile of %s, and reads its default",
    (_case, regionProfile, region, permittedPurposeIds) => {
      const reader = createConsentCookieReader({
        globalPrivacyControl: { purposeIds: regionProfile.optOutPurposeIds },
        installedPolicy: INSTALLED,
        regionProfile,
      });

      expect(reader.read(undefined, { now: NOW, region })).toEqual({
        permittedPurposeIds,
        prompt: false,
        status: "first-visit",
      });
    },
  );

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
    ["a profile that is an array", [["US"], ["analytics"]]],
    ["a missing region list", { optOutPurposeIds: ["analytics"] }],
    ["a missing purpose list", { optOutRegions: ["US"] }],
    ["a region list that is not an array", { ...VALID, optOutRegions: "US" }],
    [
      "a purpose list that is not an array",
      { ...VALID, optOutPurposeIds: "analytics" },
    ],
    [
      "a region list behind an accessor",
      Object.defineProperty(
        { optOutPurposeIds: ["analytics"] },
        "optOutRegions",
        { enumerable: true, get: () => ["US"] },
      ),
    ],
    [
      "an inherited purpose list",
      Object.assign(
        Object.create({ optOutPurposeIds: ["analytics"] }) as object,
        { optOutRegions: ["US"] },
      ),
    ],
    ["a sparse region list", { ...VALID, optOutRegions: sparse }],
    [
      "a region entry behind an accessor",
      { ...VALID, optOutRegions: accessorEntry },
    ],
    [
      'a region entry "USA", which is not a code',
      { ...VALID, optOutRegions: ["USA"] },
    ],
    ['a region entry "U"', { ...VALID, optOutRegions: ["U"] }],
    ['a region entry "US-"', { ...VALID, optOutRegions: ["US-"] }],
    ['a region entry "US-ABCD"', { ...VALID, optOutRegions: ["US-ABCD"] }],
    [
      'a region entry " US", with a space',
      { ...VALID, optOutRegions: [" US"] },
    ],
    [
      // U+017F, the long s, upper-cases to "S" only outside ASCII.
      'a region entry "uſ", a code only after non-ASCII upper-casing',
      { ...VALID, optOutRegions: ["uſ"] },
    ],
    ["an empty region entry", { ...VALID, optOutRegions: [""] }],
    ["a region entry that is a number", { ...VALID, optOutRegions: [840] }],
    ["an empty region list", { ...VALID, optOutRegions: [] }],
    ['"US" twice', { ...VALID, optOutRegions: ["US", "US"] }],
    ['"US" and "us" in one list', { ...VALID, optOutRegions: ["US", "us"] }],
    ["an empty purpose list", { ...VALID, optOutPurposeIds: [] }],
    [
      "an unknown purpose",
      { ...VALID, optOutPurposeIds: ["analytics", "marketing"] },
    ],
    [
      "a purpose id in another case",
      { ...VALID, optOutPurposeIds: ["Analytics"] },
    ],
    [
      "a purpose id that is not a string",
      { ...VALID, optOutPurposeIds: ["analytics", 1] },
    ],
    [
      "a duplicate purpose",
      { ...VALID, optOutPurposeIds: ["analytics", "analytics"] },
    ],
    [
      "a purpose without the purpose it depends on",
      { ...VALID, optOutPurposeIds: ["sharing"] },
    ],
    [
      "a purpose whose dependency is listed without that one's own",
      { ...VALID, optOutPurposeIds: ["resale", "sharing"] },
    ],
    [
      "one purpose of several without the purpose it depends on",
      { ...VALID, optOutPurposeIds: ["advertising", "analytics", "resale"] },
    ],
  ] as const)("refuses %s with core's TypeError", (_case, regionProfile) => {
    const error = thrownBy(() =>
      create({ installedPolicy: INSTALLED, regionProfile }),
    );

    expect(error).toBeInstanceOf(TypeError);
    expect(error).toEqual(INVALID);
  });

  it("refuses a regionProfile without globalPrivacyControl for each of its purposes", () => {
    const message =
      "regionProfile requires globalPrivacyControl for each of its purposes.";

    // Without globalPrivacyControl a profile is created: each read then
    // passes privacyRestrictions instead (consent-cookie-reader.privacy-
    // restrictions.test.ts).
    for (const globalPrivacyControl of [{ purposeIds: ["advertising"] }]) {
      const error = thrownBy(() =>
        create({
          ...(globalPrivacyControl === undefined
            ? {}
            : { globalPrivacyControl }),
          installedPolicy: INSTALLED,
          regionProfile: VALID,
        }),
      );

      expect(error).toBeInstanceOf(TypeError);
      expect(error).toEqual(new TypeError(message));
    }

    // Wiring only some of the profile's purposes is not enough.
    expect(
      thrownBy(() =>
        create({
          globalPrivacyControl: { purposeIds: ["advertising"] },
          installedPolicy: INSTALLED,
          regionProfile: {
            optOutPurposeIds: ["functional", "advertising"],
            optOutRegions: ["US"],
          },
        }),
      ),
    ).toEqual(new TypeError(message));
  });

  it("refuses a profile the options hold only through an accessor or a prototype", () => {
    const getter = vi.fn(() => VALID);
    const accessor = Object.defineProperty(
      { installedPolicy: INSTALLED },
      "regionProfile",
      { enumerable: true, get: getter },
    );
    const inherited = Object.assign(
      Object.create({ regionProfile: VALID }) as object,
      { installedPolicy: INSTALLED },
    );

    for (const options of [accessor, inherited]) {
      const error = thrownBy(() => create(options));
      expect(error).toBeInstanceOf(TypeError);
      expect(error).toEqual(INVALID);
    }
    expect(getter).not.toHaveBeenCalled();
  });

  it("reads as a reader without a profile when the profile is undefined", () => {
    const reader = create({
      installedPolicy: INSTALLED,
      regionProfile: undefined,
    });

    expect(reader.read(undefined, { now: NOW, region: "US" })).toEqual(
      FIRST_VISIT,
    );
  });

  it("ignores a region given at creation: the visitor's region comes with each read", () => {
    const withRegion = { ...VALID, region: "US" };
    const reader = createConsentCookieReader({
      globalPrivacyControl: GPC,
      installedPolicy: INSTALLED,
      regionProfile: withRegion,
    });

    expect(reader.read(undefined, { now: NOW })).toEqual(FIRST_VISIT);
    expect(reader.read(undefined, { now: NOW, region: "DE" })).toEqual(
      FIRST_VISIT,
    );
    expect(reader.read(undefined, { now: NOW, region: "US-CA" })).toEqual(
      ANALYTICS_DEFAULT,
    );
  });

  it("never reads a region given at creation, nor refuses one that is not a code", () => {
    const getter = vi.fn(() => "US");

    for (const regionProfile of [
      { ...VALID, region: "USA" },
      { ...VALID, region: 840 },
      Object.defineProperty({ ...VALID }, "region", {
        enumerable: true,
        get: getter,
      }),
    ]) {
      const reader = create({
        globalPrivacyControl: GPC,
        installedPolicy: INSTALLED,
        regionProfile,
      });

      expect(reader.read(undefined, { now: NOW })).toEqual(FIRST_VISIT);
      expect(reader.read(undefined, { now: NOW, region: "US" })).toEqual(
        ANALYTICS_DEFAULT,
      );
    }
    expect(getter).not.toHaveBeenCalled();
  });

  it("keeps the lists it was given, whatever the caller changes later", () => {
    const optOutRegions = ["US"];
    const optOutPurposeIds = ["analytics"];
    const reader = createConsentCookieReader({
      globalPrivacyControl: { purposeIds: ["analytics"] },
      installedPolicy: INSTALLED,
      regionProfile: { optOutPurposeIds, optOutRegions },
    });
    optOutRegions[0] = "DE";
    optOutPurposeIds.push("advertising");

    expect(reader.read(undefined, { now: NOW, region: "US" })).toEqual(
      ANALYTICS_DEFAULT,
    );
    expect(reader.read(undefined, { now: NOW, region: "DE" })).toEqual(
      FIRST_VISIT,
    );
  });
});

describe("the reader's types", () => {
  it("take the profile's two lists: RegionProfileOptions without its region", () => {
    expectTypeOf<
      NonNullable<ConsentCookieReaderOptions["regionProfile"]>
    >().toEqualTypeOf<Omit<RegionProfileOptions, "region">>();
  });

  it("take the visitor's region with each read", () => {
    expectTypeOf<ConsentCookieReadOptions["region"]>().toEqualTypeOf<
      string | null | undefined
    >();
  });

  it("let a first visit go without a prompt, while a pending grant always prompts", () => {
    const result: ConsentCookieReadResult = createConsentCookieReader({
      installedPolicy: INSTALLED,
    }).read(undefined, { now: NOW });

    if (result.status === "first-visit") {
      expectTypeOf(result.prompt).toEqualTypeOf<boolean>();
    }
    if (result.status === "pending") {
      expectTypeOf(result.prompt).toEqualTypeOf<true>();
    }
    expect(result).toEqual(FIRST_VISIT);
  });
});
