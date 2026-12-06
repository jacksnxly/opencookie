import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  type ConsentRecord,
} from "../../domain/consent-decisioning/index.js";
import {
  createPolicySnapshot,
  definePolicy,
  type PolicyPurposeDefinition,
  type PolicySnapshot,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import {
  createPolicyReconciler,
  type ConsentPolicyReconciliation,
  type ConsentPolicyReconciliationInput,
} from "../../reconciliation.js";
import { createVerifiedPolicyProjector as createVerifiedPolicyProjectorExport } from "./reconcile-policy.js";

type Purpose = Readonly<
  Pick<PolicyPurposeDefinition, "id"> &
    Partial<Omit<PolicyPurposeDefinition, "id">>
>;

interface VerifiedPolicyProjector {
  readonly currentPolicy: PolicySnapshot;
  readonly policyHistory: readonly PolicySnapshot[];
  readonly project: (
    input: ConsentPolicyReconciliationInput,
  ) => ConsentPolicyReconciliation;
}

type CreateVerifiedPolicyProjector = (
  currentPolicy: PolicySnapshot,
  policyHistory?: readonly PolicySnapshot[],
) => VerifiedPolicyProjector | undefined;

function createVerifiedPolicyProjector(
  currentPolicy: PolicySnapshot,
  policyHistory?: readonly PolicySnapshot[],
): VerifiedPolicyProjector | undefined {
  const createVerifiedPolicyProjector: CreateVerifiedPolicyProjector =
    createVerifiedPolicyProjectorExport;
  return createVerifiedPolicyProjector(currentPolicy, policyHistory);
}

function policySnapshot(
  policyVersion: string,
  purposes: readonly Purpose[],
): PolicySnapshot {
  const policy = definePolicy(completeTestPolicyDefinition({ purposes }));
  if (!policy.ok) throw new Error("Test policy must be valid.");
  return createPolicySnapshot({
    catalogueRevision: `catalogue-${policyVersion}`,
    policy: policy.policy,
    policyVersion,
  });
}

function consentRecord(
  snapshot: PolicySnapshot,
  decisions: Readonly<Record<string, "denied" | "granted">>,
  overrides: Partial<ConsentRecord> = {},
): ConsentRecord {
  return {
    decidedAt: 1_000,
    decisions: Object.entries(decisions).map(([purposeId, value]) => ({
      purposeId,
      value,
    })),
    expiresAt: 10_000,
    method: "granular",
    policy: {
      catalogueDigest: snapshot.catalogueDigest,
      decisionSurfaceDigest: snapshot.decisionSurfaceDigest,
      policyVersion: snapshot.policyVersion,
    },
    recordId: "record-1",
    revision: 1,
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    ...overrides,
  } as ConsentRecord;
}

const previous = policySnapshot("policy-1", [
  { disclosure: "Old", id: "analytics" },
]);
const current = policySnapshot("policy-2", [
  { disclosure: "New", id: "analytics" },
]);
const created = createVerifiedPolicyProjector(current, [current, previous]);
if (created === undefined) {
  throw new Error("createVerifiedPolicyProjector returned undefined.");
}
const projector = created;
const now = 2_000;
const record = consentRecord(
  current,
  { analytics: "granted" },
  { method: "accept-all" },
);

describe("createVerifiedPolicyProjector", () => {
  it.each([
    {
      name: "the key left out",
      policyHistory: undefined,
    },
    {
      name: "null",
      policyHistory: null,
    },
    {
      name: "the string policy-history",
      policyHistory: "policy-history",
    },
    {
      name: "the number 1",
      policyHistory: 1,
    },
    {
      name: "an object with a length",
      policyHistory: { 0: projector.currentPolicy, length: 1 },
    },
  ])(
    "hands a history that is not an array to the full reconciler ($name)",
    ({ name, policyHistory }) => {
      const input = {
        currentPolicy: projector.currentPolicy,
        now,
        record,
        ...(name === "the key left out" ? {} : { policyHistory }),
      } as unknown as ConsentPolicyReconciliationInput;
      const projected = projector.project(input);
      expect(projected).toEqual(createPolicyReconciler().reconcile(input));
      expect(projected).toMatchObject({
        status: "invalid",
        issues: [{ code: "invalid-policy-history", path: "policyHistory" }],
      });
    },
  );
});
