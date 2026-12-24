import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createOpenCookie,
  type DecisionStore,
  type OpenCookie,
  type PersistedConsentState,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// The visitor's last choice counts, also when it repeats an earlier one that a
// choice in between has overtaken. It must not end together with that earlier
// one and leave the choice in between to be saved.

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

/** A page whose store answers read number n after `reads[n]` milliseconds. */
function page(reads: readonly number[]) {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "marketing" }],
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
  let durable: PersistedConsentState | null = null;
  const equal = (expected: PersistedConsentState | null) =>
    durable === null || expected === null
      ? durable === expected
      : persistedConsentStatesEqual(durable, expected);
  let read = 0;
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
      if (!equal(expected)) return Promise.resolve({ status: "conflict" });
      durable = candidate;
      return Promise.resolve({ status: "written" });
    },
    read: async () => {
      const found = durable;
      const delay = reads[read++];
      if (delay) await pause(delay);
      return found === null
        ? { status: "missing" }
        : { state: found, status: "stored" };
    },
  };
  let generated = 0;
  const client = createOpenCookie({
    broadcast: () => Promise.resolve(),
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String(++generated)}`,
    now: () => 1_000,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: catalogue.policy,
      policyVersion: "policy-1",
    }),
    reconcile: () => Promise.resolve(),
    resourcePolicy: resources.resourcePolicy,
    store,
  });
  return { client, stored: () => durable?.record?.decisions };
}

/** Makes the choices with `gaps[n]` milliseconds after choice number n. */
async function choose(
  client: OpenCookie,
  choices: readonly (readonly string[])[],
  gaps: readonly number[],
) {
  await client.initialize();
  const outcomes = [];
  for (const [index, choice] of choices.entries()) {
    outcomes.push(client.savePreferences(choice));
    const gap = gaps[index];
    if (gap) await pause(gap);
  }
  return Promise.all(outcomes);
}

const BOTH = ["analytics", "marketing"];

describe("a save that repeats an earlier one a newer save has overtaken", () => {
  it.each([
    ["narrower", BOTH, ["analytics"]],
    ["wider", ["analytics"], BOTH],
    ["other", ["marketing"], ["analytics"]],
  ])("is the one that counts: %s", async (_, between, last) => {
    const { client, stored } = page([0, 0, 1, 0, 0, 0, 1]);
    const chosen = choose(client, [between, last, between, last], [0, 1, 1]);
    await vi.advanceTimersByTimeAsync(20);

    const results = await chosen;
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual(last);
    expect(results[3]?.outcome).toBe("committed");
    expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
    expect(
      Object.entries(stored() ?? {})
        .filter(([, decision]) => decision === "granted")
        .map(([id]) => id),
    ).toEqual(last);
  });
});
