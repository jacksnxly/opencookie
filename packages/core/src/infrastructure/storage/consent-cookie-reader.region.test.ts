import { describe, expect, it, vi } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import {
  createConsentCookieReader,
  type ConsentCookieReader,
  type ConsentCookieReadOptions,
} from "../../server.js";

// A site may name regions where some purposes run until the visitor objects
// (owner's rule, 2026-12-01). A server reads that default as the browser
// does: only for a request without a decision cookie whose region the
// profile lists. Every decision cookie reads as it does without a profile,
// and a region that is missing, not a code or not listed reads as today.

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

/** Every purpose, in policy order. */
const PURPOSE_IDS = [
  "advertising",
  "analytics",
  "functional",
  "resale",
  "sharing",
] as const;

// The policy as `opencookie policy install --out <file>.json` writes it.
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

const decisions = (granted: readonly string[]) =>
  Object.fromEntries(
    PURPOSE_IDS.map((id) => [id, granted.includes(id) ? "granted" : "denied"]),
  );

function record(overrides: Record<string, unknown> = {}) {
  return {
    catalogueDigest: INSTALLED.catalogueDigest,
    decidedAt: NOW - 1000,
    decisionSurfaceDigest: INSTALLED.decisionSurfaceDigest,
    decisions: decisions(PURPOSE_IDS),
    expiresAt: NOW + 180 * DAY,
    method: "accept-all",
    policyVersion: "policy-1",
    recordId: "record-1",
    revision: 1,
    ...overrides,
  };
}

// What the browser's cookie store writes: the JSON envelope, URI-encoded,
// under the drop-in's default name unless the site chose another.
const cookie = (envelope: unknown, key = "opencookie-consent") =>
  `${key}=${encodeURIComponent(JSON.stringify(envelope))}`;
const stored = (overrides?: Record<string, unknown>, key?: string) =>
  cookie({ record: record(overrides), schemaVersion: 1 }, key);

// Listed out of policy order: the default lists them in policy order.
const PROFILE = {
  optOutPurposeIds: ["sharing", "analytics", "resale", "advertising"],
  optOutRegions: ["US"],
} as const;

/** The opt-out default: the profile's purposes, and no prompt. */
const DEFAULT = {
  permittedPurposeIds: ["advertising", "analytics", "resale", "sharing"],
  prompt: false,
  status: "first-visit",
} as const;

/** Today's first visit: nothing permitted until the visitor decides. */
const FIRST_VISIT = {
  permittedPurposeIds: [],
  prompt: true,
  status: "first-visit",
} as const;

const plain = createConsentCookieReader({ installedPolicy: INSTALLED });
// A profile requires Global Privacy Control for its purposes. Wiring it is
// not sending the signal: a read sends it only with secGpc.
const GPC = { purposeIds: PROFILE.optOutPurposeIds };
const listed = createConsentCookieReader({
  globalPrivacyControl: GPC,
  installedPolicy: INSTALLED,
  regionProfile: PROFILE,
});

/** A request without a decision cookie, from `region`, whatever its type. */
const firstVisitFrom = (reader: ConsentCookieReader, region: unknown) =>
  reader.read(undefined, { now: NOW, region: region as string });

describe("a request without a decision cookie, from a region the profile lists", () => {
  it.each([
    undefined,
    null,
    "",
    ";",
    "theme=dark; lang=de",
    "opencookie-consent2=x; xopencookie-consent=y",
  ])(
    "permits the profile's purposes in policy order, without a prompt: %j",
    (header) => {
      expect(listed.read(header, { now: NOW, region: "US-CA" })).toEqual(
        DEFAULT,
      );
    },
  );

  it("freezes the result and its purposes", () => {
    const result = listed.read(undefined, { now: NOW, region: "US-CA" });

    expect(result).toEqual(DEFAULT);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.permittedPurposeIds)).toBe(true);
    expect(Object.isFrozen(listed)).toBe(true);
  });

  it("permits only the purposes the profile names", () => {
    const reader = createConsentCookieReader({
      globalPrivacyControl: { purposeIds: ["advertising"] },
      installedPolicy: INSTALLED,
      regionProfile: {
        optOutPurposeIds: ["advertising"],
        optOutRegions: ["US"],
      },
    });

    expect(reader.read(undefined, { now: NOW, region: "US" })).toEqual({
      permittedPurposeIds: ["advertising"],
      prompt: false,
      status: "first-visit",
    });
  });

  it("takes the region from each request and keeps nothing between reads", () => {
    expect(firstVisitFrom(listed, "US-CA")).toEqual(DEFAULT);
    expect(firstVisitFrom(listed, "DE")).toEqual(FIRST_VISIT);
    expect(listed.read(undefined, { now: NOW })).toEqual(FIRST_VISIT);
    expect(firstVisitFrom(listed, "US")).toEqual(DEFAULT);
  });

  it("finds the decision only under the reader's own cookie name", () => {
    const custom = createConsentCookieReader({
      globalPrivacyControl: GPC,
      installedPolicy: INSTALLED,
      key: "site_consent",
      regionProfile: PROFILE,
    });
    const rejected = stored(
      { decisions: decisions([]), method: "reject-all" },
      "site_consent",
    );

    // A decision under the drop-in's default name is not this reader's.
    expect(custom.read(stored(), { now: NOW, region: "US-CA" })).toEqual(
      DEFAULT,
    );
    expect(
      custom.read(`${stored()}; ${rejected}`, { now: NOW, region: "US-CA" }),
    ).toMatchObject({
      permittedPurposeIds: [],
      prompt: false,
      status: "active",
    });
  });

  it.each([Number.NaN, 1.5, Math.floor(NOW / 1000)])(
    "still refuses to read at the instant %s: only now makes a read throw",
    (now) => {
      expect(() => listed.read(undefined, { now, region: "US-CA" })).toThrow(
        TypeError,
      );
    },
  );
});

// Codes are compared after ASCII upper-casing only. A listed country covers
// its subdivisions; a listed subdivision does not cover its country.
describe("matching the visitor's region", () => {
  it.each([
    ['"US-CA" in the listed country "US"', ["US"], "US-CA"],
    ['"US" in the listed "US"', ["US"], "US"],
    ['"US-CA" in the listed subdivision "US-CA"', ["US-CA"], "US-CA"],
    ['the lower-case "us-ca", upper-cased before matching', ["US"], "us-ca"],
    ['the mixed-case "Us-cA" in "US-CA"', ["US-CA"], "Us-cA"],
    ['"US-CA" in a list written in lower case ("us")', ["us"], "US-CA"],
    ['"US-CA" in a list of several regions', ["CA", "US"], "US-CA"],
    ['"FR-75C", a subdivision with digits, in "FR"', ["FR"], "FR-75C"],
    ['"AT-9", a one-character subdivision, in "AT"', ["AT"], "AT-9"],
    ['"GB-ENG" in the listed "GB-ENG"', ["GB-ENG"], "GB-ENG"],
  ] as const)("applies the default to %s", (_case, optOutRegions, region) => {
    const reader = createConsentCookieReader({
      globalPrivacyControl: GPC,
      installedPolicy: INSTALLED,
      regionProfile: { ...PROFILE, optOutRegions },
    });

    expect(firstVisitFrom(reader, region)).toEqual(DEFAULT);
  });

  it.each([
    [
      'the visitor\'s "US" against only the subdivision "US-CA"',
      ["US-CA"],
      "US",
    ],
    ['"US-CA" against only another subdivision "US-NY"', ["US-NY"], "US-CA"],
    ['"CA", which is not listed', ["US"], "CA"],
    ['"DE", which is not listed', ["US", "US-CA"], "DE"],
    ['"USA", which is not a code', ["US"], "USA"],
    ['"U", which is too short', ["US"], "U"],
    ['"US-", with an empty subdivision', ["US"], "US-"],
    ['"US-ABCD", with a subdivision too long', ["US"], "US-ABCD"],
    ['" US-CA", with a leading space', ["US"], " US-CA"],
    ['"US-CA ", with a trailing space', ["US"], "US-CA "],
    ['"US_CA", with an underscore', ["US"], "US_CA"],
    ['"U$", with a symbol', ["US"], "U$"],
    // U+017F, the long s, upper-cases to "S" only outside ASCII.
    ['"uſ-ca", a code only after non-ASCII upper-casing', ["US"], "uſ-ca"],
    ['the empty region ""', ["US"], ""],
  ] as const)(
    "reads %s as today's first visit",
    (_case, optOutRegions, region) => {
      const reader = createConsentCookieReader({
        globalPrivacyControl: GPC,
        installedPolicy: INSTALLED,
        regionProfile: { ...PROFILE, optOutRegions },
      });

      expect(firstVisitFrom(reader, region)).toEqual(FIRST_VISIT);
    },
  );

  it.each([
    ["missing", {}],
    ["undefined", { region: undefined }],
    ["null", { region: null }],
  ] as const)(
    "reads a region that is %s as today's first visit",
    (_, given) => {
      expect(listed.read(undefined, { now: NOW, ...given })).toEqual(
        FIRST_VISIT,
      );
    },
  );

  it.each([
    ["the number 840", 840],
    ["true", true],
    ["an object", { code: "US" }],
    ["an array", ["US"]],
    ["a String object", Object("US-CA") as unknown],
  ] as const)(
    "reads a region that is not a string, %s, as today's first visit",
    (_, region) => {
      expect(firstVisitFrom(listed, region)).toEqual(FIRST_VISIT);
    },
  );

  it("never converts a region to a string to read it", () => {
    const toString = vi.fn(() => "US-CA");

    expect(firstVisitFrom(listed, { toString })).toEqual(FIRST_VISIT);
    expect(toString).not.toHaveBeenCalled();
  });

  it("reads a region the options hold only through an accessor or a prototype as unknown, without running the accessor", () => {
    const getter = vi.fn(() => "US-CA");
    const throwing = vi.fn((): string => {
      throw new Error("The region cannot be read.");
    });
    const viaAccessor = (get: () => string) =>
      Object.defineProperty({ now: NOW }, "region", { enumerable: true, get });
    const inherited: unknown = Object.assign(
      Object.create({ region: "US-CA" }) as object,
      { now: NOW },
    );

    for (const options of [
      viaAccessor(getter),
      viaAccessor(throwing),
      inherited,
    ]) {
      expect(
        listed.read(undefined, options as ConsentCookieReadOptions),
      ).toEqual(FIRST_VISIT);
    }
    expect(getter).not.toHaveBeenCalled();
    expect(throwing).not.toHaveBeenCalled();
  });

  it("reads a region as today's first visit on a reader without a profile", () => {
    expect(firstVisitFrom(plain, "US-CA")).toEqual(FIRST_VISIT);
    expect(firstVisitFrom(plain, "US")).toEqual(FIRST_VISIT);
  });
});

// Only the missing cookie changes. A decision, a pending grant and anything
// the reader cannot trust read exactly as they do without a profile, from a
// listed region or not, with Global Privacy Control or without.
describe("a decision cookie from a region the profile lists", () => {
  const gpc = GPC;
  const today = createConsentCookieReader({
    globalPrivacyControl: gpc,
    installedPolicy: INSTALLED,
  });
  const withProfile = createConsentCookieReader({
    globalPrivacyControl: gpc,
    installedPolicy: INSTALLED,
    regionProfile: PROFILE,
  });
  /** A new choice the browser is storing next to the confirmed record. */
  const pendingGrant = (candidate: Record<string, unknown>) => ({
    candidate: record({ decidedAt: NOW - 800, revision: 2, ...candidate }),
    kind: "decision",
    receiptOccurredAt: NOW - 700,
    transitionId: "transition-2",
  });
  /** A first grant the browser has stored but not read back yet. */
  const pendingOnly = cookie({
    pendingGrant: {
      candidate: record({ decidedAt: NOW - 800 }),
      kind: "decision",
      receiptOccurredAt: NOW - 700,
      transitionId: "transition-1",
    },
    schemaVersion: 1,
  });

  it.each<[string, string, Record<string, unknown>]>([
    [
      "accept all, which grants more than the profile",
      stored(),
      {
        decidedAt: NOW - 1000,
        expiresAt: NOW + 180 * DAY,
        method: "accept-all",
        permittedPurposeIds: [...PURPOSE_IDS],
        policyVersion: "policy-1",
        prompt: false,
        status: "active",
      },
    ],
    [
      "a granular choice granting fewer purposes than the profile",
      stored({ decisions: decisions(["advertising"]), method: "granular" }),
      { permittedPurposeIds: ["advertising"], prompt: false, status: "active" },
    ],
    [
      "a granular choice granting only a purpose outside the profile",
      stored({ decisions: decisions(["functional"]), method: "granular" }),
      { permittedPurposeIds: ["functional"], prompt: false, status: "active" },
    ],
    [
      "reject all",
      stored({ decisions: decisions([]), method: "reject-all" }),
      { permittedPurposeIds: [], prompt: false, status: "active" },
    ],
    [
      "a withdrawal",
      stored({
        decisions: decisions([]),
        method: "withdrawal",
        revision: 2,
        withdrawnAt: NOW - 500,
      }),
      { method: "withdrawal", permittedPurposeIds: [], status: "withdrawn" },
    ],
    [
      "an expired decision",
      stored({ decidedAt: NOW - 200 * DAY, expiresAt: NOW - 20 * DAY }),
      { permittedPurposeIds: [], prompt: true, status: "expired" },
    ],
    [
      "only a grant the browser has not read back",
      pendingOnly,
      { permittedPurposeIds: [], prompt: true, status: "pending" },
    ],
    [
      "a narrower choice the browser is still saving",
      cookie({
        pendingGrant: pendingGrant({
          decisions: decisions(["functional"]),
          method: "granular",
        }),
        record: record(),
        schemaVersion: 1,
      }),
      { permittedPurposeIds: ["functional"], status: "active" },
    ],
    [
      "a decision the browser is restoring",
      cookie({
        pendingGrant: { kind: "restore", transitionId: "transition-3" },
        record: record({
          decisions: decisions(["functional"]),
          method: "granular",
        }),
        schemaVersion: 1,
      }),
      { permittedPurposeIds: ["functional"], status: "active" },
    ],
    [
      "a value that is not JSON",
      "opencookie-consent=not-json",
      { reason: "malformed-json", status: "invalid" },
    ],
    [
      "an empty value",
      "opencookie-consent=",
      { reason: "malformed-json", status: "invalid" },
    ],
    [
      "a broken percent-encoding",
      "opencookie-consent=%E0%A4%A",
      { reason: "malformed-json", status: "invalid" },
    ],
    [
      "a future schema",
      cookie({ record: record(), schemaVersion: 2 }),
      { reason: "future-schema", status: "invalid" },
    ],
    [
      "an invalid record",
      cookie({ record: { ...record(), decisions: "all" }, schemaVersion: 1 }),
      { reason: "invalid-record", status: "invalid" },
    ],
    [
      "two decision cookies",
      `${stored({ decisions: decisions([]), method: "reject-all" })}; ${stored()}`,
      { reason: "ambiguous-duplicate", status: "invalid" },
    ],
    [
      "a decision under another policy version",
      stored({ policyVersion: "policy-0" }),
      { reason: "policy-identity-mismatch", status: "invalid" },
    ],
    [
      "a decision under another catalogue digest",
      stored({ catalogueDigest: "sha256-0" }),
      { reason: "policy-identity-mismatch", status: "invalid" },
    ],
    [
      "a decision under another decision surface",
      stored({ decisionSurfaceDigest: "sha256-0" }),
      { reason: "policy-identity-mismatch", status: "invalid" },
    ],
  ])("reads %s exactly as today", (_case, header, expected) => {
    for (const secGpc of [undefined, "1"]) {
      for (const region of ["US-CA", "US", "us", "DE", undefined]) {
        expect(withProfile.read(header, { now: NOW, region, secGpc })).toEqual(
          today.read(header, { now: NOW, secGpc }),
        );
      }
    }
    expect(
      withProfile.read(header, { now: NOW, region: "US-CA" }),
    ).toMatchObject(expected);
  });

  it("permits nothing it cannot trust, though the profile lists the region", () => {
    for (const header of [
      "opencookie-consent=not-json",
      pendingOnly,
      stored({ policyVersion: "policy-0" }),
    ]) {
      const read = withProfile.read(header, { now: NOW, region: "US-CA" });
      expect(read.permittedPurposeIds).toEqual([]);
      expect(read.prompt).toBe(true);
    }
  });
});

// As in the browser, Global Privacy Control removes the purposes the site
// named for it, and every purpose that depends on one of them. A profile
// requires the signal wired for each of its purposes, so a visitor who sends
// it gets none of the profile's purposes. The signal never adds a purpose.
describe("Global Privacy Control under the default", () => {
  const NOTHING = {
    permittedPurposeIds: [],
    prompt: false,
    status: "first-visit",
  } as const;
  const withGpc = (
    purposeIds: readonly string[],
    optOutPurposeIds: readonly string[] = PROFILE.optOutPurposeIds,
  ) =>
    createConsentCookieReader({
      globalPrivacyControl: { purposeIds },
      installedPolicy: INSTALLED,
      regionProfile: { ...PROFILE, optOutPurposeIds },
    });
  const signalled = (reader: ConsentCookieReader, secGpc = "1") =>
    reader.read(undefined, { now: NOW, region: "US-CA", secGpc });

  it("permits nothing, still without a prompt, when it restricts every purpose of the profile", () => {
    const result = signalled(withGpc(PROFILE.optOutPurposeIds));

    expect(result).toEqual(NOTHING);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.permittedPurposeIds)).toBe(true);
  });

  it("removes a restricted purpose alone, when the profile names only it", () => {
    expect(signalled(withGpc(["advertising"], ["advertising"]))).toEqual(
      NOTHING,
    );
  });

  it("never adds a purpose: restricting one outside the profile changes nothing else", () => {
    const outside = withGpc(["advertising", "functional"], ["advertising"]);

    expect(signalled(outside)).toEqual(NOTHING);
    expect(
      outside.read(undefined, { now: NOW, region: "US-CA" })
        .permittedPurposeIds,
    ).toEqual(["advertising"]);
  });

  it.each(["1", "1, 1", "0, 1", "1,1", "1 , 0"])(
    "carries the signal when any copy is exactly 1: %j",
    (secGpc) => {
      const result = signalled(withGpc(PROFILE.optOutPurposeIds), secGpc);

      expect(result.permittedPurposeIds).toEqual([]);
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.permittedPurposeIds)).toBe(true);
    },
  );

  it.each([undefined, null, "", "0", "true", "11", "0, 0", "1x"])(
    "restricts nothing without the signal: %j",
    (secGpc) => {
      expect(
        withGpc(PROFILE.optOutPurposeIds).read(undefined, {
          now: NOW,
          region: "US-CA",
          secGpc,
        }),
      ).toEqual(DEFAULT);
    },
  );

  it("restricts nothing outside a listed region, where nothing is permitted", () => {
    expect(
      withGpc(PROFILE.optOutPurposeIds).read(undefined, {
        now: NOW,
        region: "DE",
        secGpc: "1",
      }),
    ).toEqual(FIRST_VISIT);
  });
});
