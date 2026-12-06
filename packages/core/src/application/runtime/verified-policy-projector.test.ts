import { describe, expect, it, vi } from "vitest";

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

vi.mock(
  import("../../domain/policy-catalogue/index.js"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      createPolicySnapshot: vi.fn(actual.createPolicySnapshot),
      definePolicy: vi.fn(actual.definePolicy),
    };
  },
);

const definePolicyMock = vi.mocked(definePolicy);
const createPolicySnapshotMock = vi.mocked(createPolicySnapshot);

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
  const createVerifiedPolicyProjector =
    createVerifiedPolicyProjectorExport as CreateVerifiedPolicyProjector;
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

function mismatchedDigests(snapshot: PolicySnapshot): PolicySnapshot {
  return {
    ...snapshot,
    catalogueDigest: `${snapshot.catalogueDigest}mismatch`,
  };
}

function sameIdentityOtherPolicy(
  identity: PolicySnapshot,
  policy: PolicySnapshot["policy"],
): PolicySnapshot {
  return {
    catalogueDigest: identity.catalogueDigest,
    catalogueRevision: identity.catalogueRevision,
    decisionSurfaceDigest: identity.decisionSurfaceDigest,
    policy,
    policyVersion: identity.policyVersion,
  };
}

function reconciliation(
  currentPolicy: PolicySnapshot,
  policyHistory: readonly PolicySnapshot[],
  record: ConsentRecord,
  now = 2_000,
): ConsentPolicyReconciliationInput {
  return { currentPolicy, now, policyHistory, record };
}

const previous = policySnapshot("policy-1", [
  { disclosure: "Old", id: "analytics" },
]);
const current = policySnapshot("policy-2", [
  { disclosure: "New", id: "analytics" },
]);
const foreign = policySnapshot("policy-foreign", [
  { disclosure: "Foreign", id: "analytics" },
]);

describe("createVerifiedPolicyProjector", () => {
  describe("projects snapshots it captured", () => {
    let projector: VerifiedPolicyProjector | undefined;
    let setupFailure: Error | undefined;

    function requireProjector(): VerifiedPolicyProjector {
      if (setupFailure !== undefined) throw setupFailure;
      if (projector !== undefined) return projector;
      let created: VerifiedPolicyProjector | undefined;
      try {
        created = createVerifiedPolicyProjector(current, [current, previous]);
      } catch (error) {
        if (error instanceof Error) {
          setupFailure = error;
          throw error;
        }
        const failure = new TypeError(
          "createVerifiedPolicyProjector is not a function",
        );
        setupFailure = failure;
        throw failure;
      }
      if (created === undefined) {
        const failure = new Error(
          "createVerifiedPolicyProjector returned undefined.",
        );
        setupFailure = failure;
        throw failure;
      }
      projector = created;
      return projector;
    }

    function historyEntry(policyVersion: string): PolicySnapshot {
      const entry = requireProjector().policyHistory.find(
        (snapshot) => snapshot.policyVersion === policyVersion,
      );
      if (entry === undefined) {
        throw new Error(`No captured history entry for ${policyVersion}.`);
      }
      return entry;
    }

    function projectCalls(
      input: ConsentPolicyReconciliationInput,
    ): [ConsentPolicyReconciliation, [number, number]] {
      const captured = requireProjector();
      definePolicyMock.mockClear();
      createPolicySnapshotMock.mockClear();
      const projected = captured.project(input);
      return [
        projected,
        [
          definePolicyMock.mock.calls.length,
          createPolicySnapshotMock.mock.calls.length,
        ],
      ];
    }

    function expectOwn(input: ConsentPolicyReconciliationInput): void {
      const [projected, policyCalls] = projectCalls(input);
      expect(projected).toEqual(createPolicyReconciler().reconcile(input));
      expect(policyCalls).toEqual([0, 0]);
    }

    function expectCopied(input: ConsentPolicyReconciliationInput): void {
      const [projected, policyCalls] = projectCalls(input);
      expect(projected).toEqual(createPolicyReconciler().reconcile(input));
      expect(policyCalls[0]).toBeGreaterThan(0);
      expect(policyCalls[1]).toBeGreaterThan(0);
    }

    function expectReverified(input: ConsentPolicyReconciliationInput): void {
      const projected = requireProjector().project(input);
      const reconciled = createPolicyReconciler().reconcile(input);
      expect(projected).toEqual(reconciled);
      expect(reconciled.issues.map((issue) => issue.code)).toContain(
        "invalid-policy-snapshot",
      );
    }

    describe("like the public reconciler", () => {
      it("projects a record under the current policy", () => {
        const captured = requireProjector();
        expectOwn(
          reconciliation(
            captured.currentPolicy,
            captured.policyHistory,
            consentRecord(captured.currentPolicy, { analytics: "granted" }),
          ),
        );
      });

      it("projects a record under the earlier policy", () => {
        const captured = requireProjector();
        const earlier = historyEntry("policy-1");
        expectOwn(
          reconciliation(
            captured.currentPolicy,
            captured.policyHistory,
            consentRecord(earlier, { analytics: "granted" }),
          ),
        );
      });

      it("projects a withdrawal", () => {
        const captured = requireProjector();
        expectOwn(
          reconciliation(
            captured.currentPolicy,
            captured.policyHistory,
            consentRecord(
              captured.currentPolicy,
              { analytics: "denied" },
              { method: "withdrawal", withdrawnAt: 1_500 },
            ),
          ),
        );
      });

      it("projects a record read after it expired", () => {
        const captured = requireProjector();
        expectOwn(
          reconciliation(
            captured.currentPolicy,
            captured.policyHistory,
            consentRecord(captured.currentPolicy, { analytics: "granted" }),
            20_000,
          ),
        );
      });

      it("projects a record under a policy in no history entry", () => {
        const captured = requireProjector();
        expectOwn(
          reconciliation(
            captured.currentPolicy,
            captured.policyHistory,
            consentRecord(foreign, { analytics: "granted" }),
          ),
        );
      });

      it("projects a malformed record", () => {
        const captured = requireProjector();
        expectOwn(
          reconciliation(
            captured.currentPolicy,
            captured.policyHistory,
            {} as ConsentRecord,
          ),
        );
      });

      it("projects a now of NaN", () => {
        const captured = requireProjector();
        expectOwn(
          reconciliation(
            captured.currentPolicy,
            captured.policyHistory,
            consentRecord(captured.currentPolicy, { analytics: "granted" }),
            Number.NaN,
          ),
        );
      });

      it("projects a history holding the same captured entry twice", () => {
        const captured = requireProjector();
        const earlier = historyEntry("policy-1");
        expectOwn(
          reconciliation(
            captured.currentPolicy,
            [earlier, earlier],
            consentRecord(earlier, { analytics: "granted" }),
          ),
        );
      });
    });

    describe("re-verifies a snapshot it did not capture", () => {
      it("re-verifies a current policy with the same identity and another policy", () => {
        const captured = requireProjector();
        expectReverified(
          reconciliation(
            sameIdentityOtherPolicy(
              captured.currentPolicy,
              historyEntry("policy-1").policy,
            ),
            captured.policyHistory,
            consentRecord(captured.currentPolicy, { analytics: "granted" }),
          ),
        );
      });

      it("re-verifies a history entry with the same identity and another policy", () => {
        const captured = requireProjector();
        const earlier = historyEntry("policy-1");
        expectReverified(
          reconciliation(
            captured.currentPolicy,
            [sameIdentityOtherPolicy(earlier, captured.currentPolicy.policy)],
            consentRecord(earlier, { analytics: "granted" }),
          ),
        );
      });

      it("re-verifies a copy of the captured current policy", () => {
        const captured = requireProjector();
        expectCopied(
          reconciliation(
            { ...captured.currentPolicy },
            captured.policyHistory,
            consentRecord(captured.currentPolicy, { analytics: "granted" }),
          ),
        );
      });

      it("re-verifies a copy of a captured history entry", () => {
        const captured = requireProjector();
        const earlier = historyEntry("policy-1");
        expectCopied(
          reconciliation(
            captured.currentPolicy,
            [{ ...earlier }],
            consentRecord(earlier, { analytics: "granted" }),
          ),
        );
      });

      it("re-verifies a current policy whose digests do not match", () => {
        const captured = requireProjector();
        expectReverified(
          reconciliation(
            mismatchedDigests(captured.currentPolicy),
            captured.policyHistory,
            consentRecord(captured.currentPolicy, { analytics: "granted" }),
          ),
        );
      });

      it("re-verifies a history entry whose digests do not match", () => {
        const captured = requireProjector();
        const earlier = historyEntry("policy-1");
        expectReverified(
          reconciliation(
            captured.currentPolicy,
            [mismatchedDigests(earlier)],
            consentRecord(earlier, { analytics: "granted" }),
          ),
        );
      });
    });
  });

  describe("creation", () => {
    it("returns undefined for a current policy whose digests do not match", () => {
      expect(
        createVerifiedPolicyProjector(mismatchedDigests(current)),
      ).toBeUndefined();
    });

    it("returns undefined for a history entry whose digests do not match", () => {
      expect(
        createVerifiedPolicyProjector(current, [mismatchedDigests(previous)]),
      ).toBeUndefined();
    });

    it("returns undefined for a history that is not an array", () => {
      expect(
        createVerifiedPolicyProjector(current, {} as never),
      ).toBeUndefined();
    });

    it("freezes the current policy and each history entry", () => {
      const created = createVerifiedPolicyProjector(current, [
        current,
        previous,
      ]);
      expect(created).toBeDefined();
      if (created === undefined) return;
      expect(Object.isFrozen(created.currentPolicy)).toBe(true);
      expect(created.policyHistory.length).toBeGreaterThan(0);
      for (const entry of created.policyHistory) {
        expect(Object.isFrozen(entry)).toBe(true);
      }
    });
  });
});
