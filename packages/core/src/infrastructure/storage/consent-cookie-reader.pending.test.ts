import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import { createConsentCookieReader } from "../../server.js";

// The browser stores a new choice next to the confirmed one until it is read
// back. A server never permits what that choice turns off, and it reads a
// decision the browser is only restoring as it is stored. A request that
// repeats Sec-GPC carries the signal when any copy is exactly "1".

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

const cookie = (envelope: unknown) =>
  `opencookie-consent=${encodeURIComponent(JSON.stringify(envelope))}`;

const choosing = (
  confirmed: Record<string, unknown>,
  candidate: Record<string, unknown>,
) =>
  cookie({
    pendingGrant: {
      candidate: record({ decidedAt: NOW - 800, revision: 2, ...candidate }),
      kind: "decision",
      receiptOccurredAt: NOW - 700,
      transitionId: "transition-2",
    },
    record: record(confirmed),
    schemaVersion: 1,
  });

describe("a choice the browser has not read back yet", () => {
  const reader = createConsentCookieReader({ installedPolicy: installed() });

  it("permits nothing it turns off, though the confirmed decision granted it", () => {
    const header = choosing(
      {},
      {
        decisions: { advertising: "denied", analytics: "granted" },
        method: "granular",
      },
    );

    expect(reader.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: ["analytics"],
      status: "active",
    });
  });

  it("permits nothing when it swaps one purpose for another", () => {
    const header = choosing(
      {
        decisions: { advertising: "denied", analytics: "granted" },
        method: "granular",
      },
      {
        decisions: { advertising: "granted", analytics: "denied" },
        method: "granular",
      },
    );

    expect(reader.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: [],
    });
  });

  it("reads a decision the browser is restoring as it is stored", () => {
    const header = cookie({
      pendingGrant: { kind: "restore", transitionId: "transition-3" },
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
});

describe("a request that repeats Sec-GPC", () => {
  const reader = createConsentCookieReader({
    globalPrivacyControl: { purposeIds: ["advertising"] },
    installedPolicy: installed(),
  });
  const header = cookie({ record: record(), schemaVersion: 1 });

  it.each(["1, 1", "0, 1", "1,1", "1 , 0"])(
    "carries the signal when any copy is exactly 1: %j",
    (secGpc) => {
      expect(reader.read(header, { now: NOW, secGpc })).toMatchObject({
        permittedPurposeIds: ["analytics"],
      });
    },
  );

  it.each(["0, 0", "11", "true, 0", "1x"])(
    "carries no signal when no copy is exactly 1: %j",
    (secGpc) => {
      expect(reader.read(header, { now: NOW, secGpc })).toMatchObject({
        permittedPurposeIds: ["advertising", "analytics"],
      });
    },
  );
});
