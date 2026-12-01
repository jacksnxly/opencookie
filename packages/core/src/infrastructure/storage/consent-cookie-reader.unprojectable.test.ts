import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import { createConsentCookieReader } from "../../server.js";

// The browser stores a new choice next to the confirmed one until it is read
// back. When the reader cannot project that choice under the installed
// policy, it permits nothing, not what the confirmed decision grants.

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

describe("a pending choice the reader cannot project", () => {
  const reader = createConsentCookieReader({ installedPolicy: installed() });

  it.each<[string, Record<string, unknown>]>([
    ["under another policy version", { policyVersion: "policy-0" }],
    [
      "under another catalogue digest",
      { catalogueDigest: "sha256-" + "A".repeat(43) + "=" },
    ],
    ["missing a purpose", { decisions: { analytics: "granted" } }],
    [
      "carrying a purpose the policy does not have",
      {
        decisions: {
          advertising: "granted",
          analytics: "granted",
          sharing: "granted",
        },
      },
    ],
  ])(
    "permits nothing, though the confirmed decision grants every purpose: %s",
    (_, candidate) => {
      expect(
        reader.read(choosing({}, candidate), { now: NOW }).permittedPurposeIds,
      ).toEqual([]);
    },
  );
});
