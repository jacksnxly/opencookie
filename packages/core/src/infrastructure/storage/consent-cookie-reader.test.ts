import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import { createConsentCookieReader } from "../../server.js";

// A server reads the decision the browser stored in its consent cookie, for
// example to leave a tag manager out of the page until analytics is allowed.
// It never permits a purpose the stored decision does not grant, and whatever
// it cannot trust permits nothing.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const purpose = (id: string, label: string): PolicyPurposeDefinition => ({
  dataCategoryIds: ["usage-event"],
  disclosure: `${label} disclosure.`,
  id,
  label,
  operationIds: ["aggregate-measurement"],
  providerIds: ["site-operator"],
  recipientIds: ["site-operator"],
  retentionIds: ["session"],
});

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "aggregate-measurement" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    purpose("analytics", "Analytics"),
    purpose("advertising", "Advertising"),
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "session" }],
};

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

function record(overrides: Record<string, unknown> = {}) {
  const policy = installed();
  return {
    catalogueDigest: policy.catalogueDigest,
    decidedAt: NOW - 1000,
    decisionSurfaceDigest: policy.decisionSurfaceDigest,
    decisions: { advertising: "granted", analytics: "granted" },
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

const NOTHING = { permittedPurposeIds: [], prompt: true };

describe("reading the stored decision from a Cookie header", () => {
  const reader = createConsentCookieReader({ installedPolicy: installed() });

  it.each([undefined, null, "", "theme=dark; lang=de"])(
    "finds no decision in %j",
    (header) => {
      expect(reader.read(header, { now: NOW })).toEqual({
        ...NOTHING,
        status: "first-visit",
      });
    },
  );

  it("permits every purpose after accept all", () => {
    expect(reader.read(`theme=dark; ${stored()}`, { now: NOW })).toEqual({
      decidedAt: NOW - 1000,
      expiresAt: NOW + 180 * DAY,
      method: "accept-all",
      permittedPurposeIds: ["advertising", "analytics"],
      policyVersion: "policy-1",
      prompt: false,
      status: "active",
    });
  });

  it("permits only what a granular choice granted", () => {
    const header = stored({
      decisions: { advertising: "denied", analytics: "granted" },
      method: "granular",
    });

    expect(reader.read(header, { now: NOW })).toMatchObject({
      method: "granular",
      permittedPurposeIds: ["analytics"],
      prompt: false,
      status: "active",
    });
  });

  it("permits nothing after reject all", () => {
    const header = stored({
      decisions: { advertising: "denied", analytics: "denied" },
      method: "reject-all",
    });

    expect(reader.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: [],
      prompt: false,
      status: "active",
    });
  });

  it("permits nothing after a withdrawal", () => {
    const header = stored({
      decisions: { advertising: "denied", analytics: "denied" },
      method: "withdrawal",
      revision: 2,
      withdrawnAt: NOW - 500,
    });

    expect(reader.read(header, { now: NOW })).toMatchObject({
      method: "withdrawal",
      permittedPurposeIds: [],
      status: "withdrawn",
    });
  });

  it("permits nothing once the decision expired, and asks again", () => {
    expect(reader.read(stored(), { now: NOW + 181 * DAY })).toMatchObject({
      ...NOTHING,
      status: "expired",
    });
  });

  it.each([
    { policyVersion: "policy-0" },
    { catalogueDigest: "sha256-0" },
    { decisionSurfaceDigest: "sha256-0" },
  ])("fails closed on a decision made under another policy: %j", (other) => {
    expect(reader.read(stored(other), { now: NOW })).toEqual({
      ...NOTHING,
      reason: "policy-identity-mismatch",
      status: "invalid",
    });
  });

  // A visitor's clock often runs ahead of the server's. The browser treats a
  // stored transition later than its clock as the earliest possible now, and
  // so does the reader.
  it("reads a decision made by a clock ahead of the server's as made now", () => {
    const header = stored({
      decidedAt: NOW + 120_000,
      expiresAt: NOW + 120_000 + 180 * DAY,
    });

    expect(reader.read(header, { now: NOW })).toMatchObject({
      decidedAt: NOW + 120_000,
      permittedPurposeIds: ["advertising", "analytics"],
      status: "active",
    });
  });

  it("fails closed on two cookies with the decision's name", () => {
    expect(reader.read(`${stored()}; ${stored()}`, { now: NOW })).toEqual({
      ...NOTHING,
      reason: "ambiguous-duplicate",
      status: "invalid",
    });
  });

  it.each([
    ["opencookie-consent=%E0%A4%A", "malformed-json"],
    ["opencookie-consent=not-json", "malformed-json"],
    ["opencookie-consent=", "malformed-json"],
    [cookie({ record: record(), schemaVersion: 2 }), "future-schema"],
    [
      cookie({ record: { ...record(), decisions: "all" }, schemaVersion: 1 }),
      "invalid-record",
    ],
    [
      stored({ decisions: { analytics: "granted" }, method: "granular" }),
      "invalid-record",
    ],
  ])("fails closed on %s", (header, reason) => {
    expect(reader.read(header, { now: NOW })).toEqual({
      ...NOTHING,
      reason,
      status: "invalid",
    });
  });

  // A grant counts only after its record is read back.
  it("permits nothing while only an unconfirmed grant is stored", () => {
    const header = cookie({
      pendingGrant: {
        candidate: record(),
        kind: "decision",
        receiptOccurredAt: NOW - 500,
        transitionId: "transition-1",
      },
      schemaVersion: 1,
    });

    expect(reader.read(header, { now: NOW })).toEqual({
      ...NOTHING,
      status: "pending",
    });
  });

  it("reads the confirmed decision, not a wider grant still pending", () => {
    const header = cookie({
      pendingGrant: {
        candidate: record({ decidedAt: NOW - 800, revision: 2 }),
        kind: "decision",
        receiptOccurredAt: NOW - 700,
        transitionId: "transition-2",
      },
      record: record({
        decisions: { advertising: "denied", analytics: "granted" },
        method: "granular",
      }),
      schemaVersion: 1,
    });

    expect(reader.read(header, { now: NOW })).toMatchObject({
      method: "granular",
      permittedPurposeIds: ["analytics"],
      status: "active",
    });
  });

  it("reads the cookie name the browser was given", () => {
    const custom = createConsentCookieReader({
      installedPolicy: installed(),
      key: "site_consent",
    });
    const header = `opencookie-consent=x; ${stored(undefined, "site_consent")}`;

    expect(custom.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: ["advertising", "analytics"],
      status: "active",
    });
  });

  it.each([Number.NaN, 1.5, Number.POSITIVE_INFINITY])(
    "refuses to read at the instant %s",
    (now) => {
      expect(() => reader.read(stored(), { now })).toThrow(TypeError);
    },
  );
});

// The browser option of the same name applies the signal from
// navigator.globalPrivacyControl; a server sees it as `Sec-GPC: 1`.
describe("a Global Privacy Control signal on the request", () => {
  const reader = createConsentCookieReader({
    globalPrivacyControl: { purposeIds: ["advertising"] },
    installedPolicy: installed(),
  });

  it("restricts the purposes the site named", () => {
    expect(reader.read(stored(), { now: NOW, secGpc: "1" })).toMatchObject({
      permittedPurposeIds: ["analytics"],
      status: "active",
    });
  });

  it.each([undefined, null, "", "0", "true"])(
    "restricts nothing without the signal: %j",
    (secGpc) => {
      expect(reader.read(stored(), { now: NOW, secGpc })).toMatchObject({
        permittedPurposeIds: ["advertising", "analytics"],
      });
    },
  );

  it("never creates consent", () => {
    const header = stored({
      decisions: { advertising: "denied", analytics: "denied" },
      method: "reject-all",
    });

    expect(reader.read(header, { now: NOW, secGpc: "1" })).toMatchObject({
      permittedPurposeIds: [],
    });
    expect(reader.read(undefined, { now: NOW, secGpc: "1" })).toEqual({
      ...NOTHING,
      status: "first-visit",
    });
  });

  it("is ignored by a reader the site gave no purposes for it", () => {
    const plain = createConsentCookieReader({ installedPolicy: installed() });

    expect(plain.read(stored(), { now: NOW, secGpc: "1" })).toMatchObject({
      permittedPurposeIds: ["advertising", "analytics"],
    });
  });
});

describe("creating a reader", () => {
  it("refuses an installed policy that does not derive its recorded digests", () => {
    expect(() =>
      createConsentCookieReader({
        installedPolicy: { ...installed(), catalogueDigest: "sha256-0" },
      }),
    ).toThrow(
      "The installed OpenCookie policy does not derive its recorded catalogueDigest.",
    );
    expect(() =>
      createConsentCookieReader({
        installedPolicy: { ...installed(), decisionSurfaceDigest: "sha256-0" },
      }),
    ).toThrow(
      "The installed OpenCookie policy does not derive its recorded decisionSurfaceDigest.",
    );
  });

  it("refuses an installed policy that is not a policy", () => {
    expect(() =>
      createConsentCookieReader({
        installedPolicy: { ...installed(), policy: { purposes: [] } },
      }),
    ).toThrow("The installed OpenCookie policy is invalid.");
  });

  it.each(["", "bad key", "a;b", "a=b"])(
    "refuses the cookie name %j",
    (key) => {
      expect(() =>
        createConsentCookieReader({ installedPolicy: installed(), key }),
      ).toThrow("Cookie key must be a valid HTTP cookie name.");
    },
  );

  it.each([
    [[], "globalPrivacyControl.purposeIds must list at least one purpose."],
    [
      ["marketing"],
      "globalPrivacyControl.purposeIds must name purposes of the policy.",
    ],
  ])("refuses Global Privacy Control purposes %j", (purposeIds, message) => {
    expect(() =>
      createConsentCookieReader({
        globalPrivacyControl: { purposeIds },
        installedPolicy: installed(),
      }),
    ).toThrow(message);
  });
});
