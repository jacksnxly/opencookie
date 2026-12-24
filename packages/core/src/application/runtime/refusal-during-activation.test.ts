import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import type { DecisionStore } from "../persistence/persist-grant.js";
import { createOpenCookie } from "./create-open-cookie.js";
import type { PersistedConsentState } from "./initialize-consent.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// A refusal made while an acceptance is being stored for good waits for that
// write. The page stays blocked meanwhile, however long the store takes.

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

/** A page whose store takes 2 ms for each write and 1 ms for each read. */
async function page() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "marketing" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const { policy } = catalogue;
  const defined = defineResourcePolicy({
    policy,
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
  if (!defined.ok) throw new Error("Resource policy must be valid.");
  let durable: PersistedConsentState | null = null;
  const equal = (expected: PersistedConsentState | null) =>
    durable === null || expected === null
      ? durable === expected
      : persistedConsentStatesEqual(durable, expected);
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
    compareAndSet: async (expected, candidate) => {
      await pause(2);
      if (!equal(expected)) return { status: "conflict" };
      durable = candidate;
      return { status: "written" };
    },
    read: async () => {
      const found = durable;
      await pause(1);
      return found === null
        ? { status: "missing" }
        : { state: found, status: "stored" };
    },
  };
  let generated = 0;
  const applied: (readonly string[])[] = [];
  const client = createOpenCookie({
    broadcast: () => Promise.resolve(),
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String(++generated)}`,
    now: () => 1_000,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy,
      policyVersion: "policy-1",
    }),
    reconcile: ({ runtime }) => {
      applied.push(runtime.permittedPurposeIds);
      return Promise.resolve();
    },
    resourcePolicy: defined.resourcePolicy,
    store,
  });
  const started = client.initialize();
  await vi.advanceTimersByTimeAsync(5);
  await started;
  const permits = () => client.getSnapshot().runtime.permittedPurposeIds;
  return { applied, client, permits, stored: () => durable?.record };
}

it.each([
  ["refusal", "rejectAll"],
  ["withdrawal", "withdrawConsent"],
] as const)(
  "permits nothing after a %s, at whatever moment it interrupts an acceptance",
  async (_, refuse) => {
    let finished = 0;
    for (let moment = 0; moment < 12; moment += 1) {
      const { applied, client, permits, stored } = await page();
      const accepted = client.acceptAll();
      await vi.advanceTimersByTimeAsync(moment);
      if (permits().length) finished += 1;
      applied.length = 0;

      const refused = client[refuse]();
      await vi.advanceTimersByTimeAsync(0);
      const seen: string[] = [...permits()];
      const unsubscribe = client.subscribe(() => seen.push(...permits()));
      await vi.advanceTimersByTimeAsync(50);
      await Promise.all([accepted, refused]);
      unsubscribe();

      expect(seen, `after ${String(moment)} ms`).toEqual([]);
      expect(applied.flat(), `after ${String(moment)} ms`).toEqual([]);
      const decisions = Object.values(stored()?.decisions ?? {});
      expect(decisions, `after ${String(moment)} ms`).not.toContain("granted");
    }
    // Some of these moments come after the acceptance applied, most before.
    expect(finished).toBeGreaterThan(0);
    expect(finished).toBeLessThan(6);
  },
);
