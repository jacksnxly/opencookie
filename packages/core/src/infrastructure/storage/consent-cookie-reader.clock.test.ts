import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import { createConsentCookieReader } from "../../server.js";

// The browser never reads its stored state earlier than the state's latest
// transition: the confirmed decision, a new choice it is still storing, and
// that choice's receipt. A visitor's clock can run ahead of the server's, so
// the reader takes the same latest transition as the earliest possible now. A
// decision that has expired by then permits nothing and asks again, as in the
// browser when saving the new choice fails.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
/** The confirmed decision expires 10 s after the server's now. */
const EXPIRES = NOW + 10_000;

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
    expiresAt: EXPIRES,
    method: "accept-all",
    policyVersion: "policy-1",
    recordId: "record-1",
    revision: 1,
    ...overrides,
  };
}

/** The confirmed decision, and a new choice saved at `receiptOccurredAt`. */
const choosing = (
  candidate: Record<string, unknown>,
  receiptOccurredAt: number,
) =>
  `opencookie-consent=${encodeURIComponent(
    JSON.stringify({
      pendingGrant: {
        candidate: record({
          expiresAt: NOW + 180 * DAY,
          revision: 2,
          ...candidate,
        }),
        kind: "decision",
        receiptOccurredAt,
        transitionId: "transition-2",
      },
      record: record(),
      schemaVersion: 1,
    }),
  )}`;

const EXPIRED = { permittedPurposeIds: [], prompt: true, status: "expired" };

describe("a choice saved by a clock ahead of the server's", () => {
  const reader = createConsentCookieReader({ installedPolicy: installed() });

  it("is read at its receipt, after the confirmed decision expired", () => {
    // Made 5 s before the decision expires and saved 30 s after it, by a
    // visitor's clock 40 s ahead of the server's.
    const header = choosing({ decidedAt: EXPIRES - 5_000 }, EXPIRES + 30_000);
    expect(reader.read(header, { now: NOW })).toMatchObject(EXPIRED);
  });

  it("is read at its own time, after the confirmed decision expired", () => {
    const header = choosing({ decidedAt: EXPIRES + 60_000 }, EXPIRES + 60_000);
    expect(reader.read(header, { now: NOW })).toMatchObject(EXPIRED);
  });

  it("keeps the decision while it has not expired at the receipt", () => {
    const header = choosing({ decidedAt: NOW + 1_000 }, EXPIRES - 1);
    expect(reader.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: ["advertising", "analytics"],
      prompt: false,
      status: "active",
    });
  });
});

describe("a choice saved before the server's now", () => {
  const reader = createConsentCookieReader({ installedPolicy: installed() });

  it("is read at the server's now", () => {
    const header = choosing(
      {
        decidedAt: NOW - 800,
        decisions: { advertising: "denied", analytics: "granted" },
        method: "granular",
      },
      NOW - 700,
    );
    expect(reader.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: ["analytics"],
      prompt: false,
      status: "active",
    });
  });
});
