import { expect, it } from "vitest";

import {
  createOpenCookie,
  type DecisionStore,
  type PersistedConsentState,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// A newer choice can overtake a refusal before anything is stored. The refusal
// then says so, as an overtaken acceptance does.

type Client = ReturnType<typeof createOpenCookie>;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "personalization" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const resources = defineResourcePolicy({
    policy: catalogue.policy,
    resources: [
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "metrics",
      },
    ],
    services: [{ id: "metrics" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return {
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: catalogue.policy,
      policyVersion: "policy-1",
    }),
    resourcePolicy: resources.resourcePolicy,
  };
}

function memoryStore() {
  let durable: PersistedConsentState | null = null;
  const equal = (left: PersistedConsentState | null) =>
    left === null || durable === null
      ? left === durable
      : persistedConsentStatesEqual(left, durable);
  const store: DecisionStore = {
    clear: () => {
      durable = null;
      return Promise.resolve();
    },
    clearIfCurrent: (expected) => {
      if (!equal(expected)) return Promise.resolve("conflict");
      durable = null;
      return Promise.resolve("cleared");
    },
    compareAndSet: (expected, candidate) => {
      if (!equal(expected)) {
        return Promise.resolve({ status: "conflict" as const });
      }
      durable = candidate;
      return Promise.resolve({ status: "written" as const });
    },
    read: () =>
      Promise.resolve(
        durable === null
          ? { status: "missing" as const }
          : { state: durable, status: "stored" as const },
      ),
  };
  return store;
}

it.each([
  ["withdrawConsent", "rejectAll", "not-applicable invalidated committed"],
  ["rejectAll", "rejectAll", "committed unchanged committed"],
  ["rejectAll", "withdrawConsent", "committed unchanged committed"],
  [
    "withdrawConsent",
    "withdrawConsent",
    "not-applicable not-applicable committed",
  ],
] as const)(
  "%s then %s, overtaken by an acceptance on a first visit, end as %s",
  async (first, second, expected) => {
    let generated = 0;
    const client: Client = createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => 1_000,
      ...runtimePolicy(),
      store: memoryStore(),
    });
    await client.initialize();

    const choices = [client[first](), client[second](), client.acceptAll()];
    const outcomes = await Promise.all(
      choices.map((choice) => choice.then((result) => result.outcome)),
    );

    expect(outcomes.join(" ")).toBe(expected);
    expect(client.getSnapshot().runtime.permittedPurposeIds).toHaveLength(2);
  },
);
