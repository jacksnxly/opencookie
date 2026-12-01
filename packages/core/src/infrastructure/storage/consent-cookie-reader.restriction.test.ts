import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import { createConsentCookieReader } from "../../server.js";

// As in the browser, a Global Privacy Control restriction removes the purposes
// it names and every purpose that depends on one of them, directly or through
// another purpose. Without the signal it removes nothing.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const purpose = (
  id: string,
  label: string,
  dependsOn?: readonly string[],
): PolicyPurposeDefinition => ({
  dataCategoryIds: ["usage-event"],
  ...(dependsOn === undefined ? {} : { dependsOn }),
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
    purpose("sharing", "Sharing", ["analytics"]),
    purpose("resale", "Resale", ["sharing"]),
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

const installedPolicy = installed();

const header = `opencookie-consent=${encodeURIComponent(
  JSON.stringify({
    record: {
      catalogueDigest: installedPolicy.catalogueDigest,
      decidedAt: NOW - 1000,
      decisionSurfaceDigest: installedPolicy.decisionSurfaceDigest,
      decisions: {
        advertising: "granted",
        analytics: "granted",
        resale: "granted",
        sharing: "granted",
      },
      expiresAt: NOW + 180 * DAY,
      method: "accept-all",
      policyVersion: "policy-1",
      recordId: "record-1",
      revision: 1,
    },
    schemaVersion: 1,
  }),
)}`;

describe("a Global Privacy Control restriction under a policy with dependencies", () => {
  const reader = createConsentCookieReader({
    globalPrivacyControl: { purposeIds: ["analytics"] },
    installedPolicy,
  });

  it("removes every purpose that depends on a restricted one, directly or through another", () => {
    expect(
      reader.read(header, { now: NOW, secGpc: "1" }).permittedPurposeIds,
    ).toEqual(["advertising"]);
  });

  it("removes nothing without the signal", () => {
    expect(reader.read(header, { now: NOW }).permittedPurposeIds).toEqual([
      "advertising",
      "analytics",
      "resale",
      "sharing",
    ]);
  });
});
