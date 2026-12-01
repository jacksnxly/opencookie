import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import { createConsentCookieReader } from "../../server.js";

// While the browser has not read back a new choice, a server permits only
// what the browser keeps permitting: purposes the confirmed decision and the
// new choice both grant, and of those only the ones whose dependencies are
// permitted too. A read needs the request's time in epoch milliseconds.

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
    purpose("analytics-sharing", "Analytics sharing", ["analytics"]),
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
    decisions: { analytics: "granted", "analytics-sharing": "granted" },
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

const choosing = (candidate: Record<string, unknown>) =>
  cookie({
    pendingGrant: {
      candidate: record({ decidedAt: NOW - 800, revision: 2, ...candidate }),
      kind: "decision",
      receiptOccurredAt: NOW - 700,
      transitionId: "transition-2",
    },
    record: record(),
    schemaVersion: 1,
  });

describe("a choice the browser has not read back yet, under a policy with dependencies", () => {
  const reader = createConsentCookieReader({ installedPolicy: installed() });

  it("permits no purpose whose dependency that choice turns off", () => {
    const header = choosing({
      decisions: { analytics: "denied", "analytics-sharing": "granted" },
      method: "granular",
    });

    expect(reader.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: [],
    });
  });

  it("keeps a purpose both grant when the choice turns off only what depends on it", () => {
    const header = choosing({
      decisions: { analytics: "granted", "analytics-sharing": "denied" },
      method: "granular",
    });

    expect(reader.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: ["analytics"],
    });
  });

  it("reads the confirmed decision with its dependency as stored", () => {
    expect(
      reader.read(cookie({ record: record(), schemaVersion: 1 }), { now: NOW }),
    ).toMatchObject({
      permittedPurposeIds: ["analytics", "analytics-sharing"],
      status: "active",
    });
  });
});

describe("the request time", () => {
  const reader = createConsentCookieReader({ installedPolicy: installed() });
  const header = cookie({
    record: record({ decidedAt: NOW - 200 * DAY, expiresAt: NOW - 20 * DAY }),
    schemaVersion: 1,
  });

  it.each([
    ["seconds", Math.floor(NOW / 1000)],
    ["zero", 0],
    ["a negative number", -1],
  ])(
    "is refused in %s, which an expired decision would otherwise outlive",
    (_, now) => {
      expect(() => reader.read(header, { now })).toThrow(
        new TypeError("now must be epoch milliseconds, such as Date.now()."),
      );
    },
  );

  it("reads an expired decision as permitting nothing at the real time", () => {
    expect(reader.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: [],
    });
  });
});
