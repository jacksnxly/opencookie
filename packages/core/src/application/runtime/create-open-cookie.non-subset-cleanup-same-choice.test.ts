import { describe, expect, it } from "vitest";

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

// A confirmed page can start the stored choice again while a failed choice
// that is not a subset of that record is still being cleaned up. The
// matching choice is a grant of what the page does not already permit, and
// a failed write adds none of it. The same choice after that cleanup has
// finished stays there too.

const STORED = ["advertising"] as const;
const OTHER = ["analytics"] as const;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "advertising" }, { id: "analytics" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");

  const policySnapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: catalogue.policy,
    policyVersion: "policy-1",
  });
  const resources = defineResourcePolicy({
    policy: catalogue.policy,
    resources: [
      {
        access: "optional",
        id: "advertising-script",
        purposeIds: ["advertising"],
        serviceId: "ads",
      },
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "metrics",
      },
    ],
    services: [{ id: "ads" }, { id: "metrics" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");

  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

function statesEqual(
  left: PersistedConsentState | null,
  right: PersistedConsentState | null,
): boolean {
  if (left === null || right === null) return left === right;
  return persistedConsentStatesEqual(left, right);
}

function exactStateStore(initial: PersistedConsentState | null = null): {
  readonly store: DecisionStore;
  readonly stored: () => PersistedConsentState | null;
} {
  let durable = initial;
  return {
    store: {
      clear: () => {
        durable = null;
        return Promise.resolve();
      },
      clearIfCurrent: (expected) => {
        if (durable === null) return Promise.resolve("cleared" as const);
        if (!statesEqual(durable, expected)) {
          return Promise.resolve("conflict" as const);
        }
        durable = null;
        return Promise.resolve("cleared" as const);
      },
      compareAndSet: (expected, candidate) => {
        if (!statesEqual(durable, expected)) {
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
    },
    stored: () => durable,
  };
}

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function heldCleanupStore(initial: PersistedConsentState | null): {
  readonly closeWrites: () => void;
  readonly holdClears: () => void;
  readonly cleanupStarted: Promise<void>;
  readonly openWrites: () => void;
  readonly releaseClears: () => void;
  readonly store: DecisionStore;
  readonly stored: () => PersistedConsentState | null;
  readonly watchReads: () => Promise<void>;
} {
  const memory = exactStateStore(initial);
  const cleanup = deferred();
  const release = deferred();
  let open = false;
  let holdClears = false;
  let watchReads = false;
  const seenRead = deferred();
  const hold = async () => {
    if (!holdClears) return;
    cleanup.resolve();
    await release.promise;
  };
  return {
    cleanupStarted: cleanup.promise,
    closeWrites: () => {
      open = false;
    },
    holdClears: () => {
      holdClears = true;
    },
    openWrites: () => {
      open = true;
    },
    releaseClears: () => {
      holdClears = false;
      release.resolve();
    },
    store: {
      clear: async () => {
        await hold();
        return memory.store.clear();
      },
      clearIfCurrent: async (expected) => {
        await hold();
        return memory.store.clearIfCurrent(expected);
      },
      compareAndSet: (expected, candidate) => {
        if (!open) return Promise.reject(new Error("write unavailable"));
        return memory.store.compareAndSet(expected, candidate);
      },
      read: () =>
        memory.store.read().then((result) => {
          if (watchReads) seenRead.resolve();
          return result;
        }),
    },
    stored: memory.stored,
    watchReads: () => {
      watchReads = true;
      return seenRead.promise;
    },
  };
}

function openCookie(store: DecisionStore, now: () => number): OpenCookie {
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now,
    ...runtimePolicy(),
    store,
  });
}

/** The decision an earlier visit stored through a real client. */
async function storedAdvertising(): Promise<PersistedConsentState> {
  const memory = exactStateStore();
  const client = openCookie(memory.store, () => 1_000);
  await client.initialize();
  const result = await client.savePreferences([...STORED]);
  const stored = memory.stored();
  if (
    result.outcome !== "committed" ||
    stored?.record?.method !== "granular" ||
    stored.record.decisions["advertising"] !== "granted" ||
    stored.record.decisions["analytics"] !== "denied"
  ) {
    throw new Error(
      "The earlier visit must store a granular grant of advertising.",
    );
  }
  return stored;
}

async function loadConfirmed(gate: ReturnType<typeof heldCleanupStore>) {
  gate.openWrites();
  const client = openCookie(gate.store, () => 2_000);
  await client.initialize();
  if (
    client.getSnapshot().grantActivation !== "active" ||
    client.getSnapshot().runtime.permittedPurposeIds.join() !== STORED.join()
  ) {
    throw new Error("The returning page must confirm the stored grant.");
  }
  gate.closeWrites();
  return client;
}

function expectNothingNew(
  client: OpenCookie,
  stored: () => PersistedConsentState | null,
  result: { readonly outcome: string },
) {
  expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  expect(result).toMatchObject({
    diagnostics: [{ code: "grant-write-failed" }],
    outcome: "pending",
  });
  expect(client.getSnapshot().grantActivation).toBe("pending");
  expect(client.getSnapshot().lastPersistenceStatus).toBe("pending");
  expect(stored()).toBeNull();
}

describe("a same choice during a failed choice's cleanup", () => {
  it("permits nothing when the stored choice starts during cleanup", async () => {
    const gate = heldCleanupStore(await storedAdvertising());
    const client = await loadConfirmed(gate);
    gate.holdClears();

    const failed = client.savePreferences([...OTHER]);
    await gate.cleanupStarted;
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);

    const seen = gate.watchReads();
    const matching = client.savePreferences([...STORED]);
    await seen;
    gate.releaseClears();
    await failed;
    const matchingResult = await matching;

    expectNothingNew(client, gate.stored, matchingResult);
  });

  it("permits nothing when the stored choice follows a failed choice", async () => {
    const gate = heldCleanupStore(await storedAdvertising());
    const client = await loadConfirmed(gate);

    await client.savePreferences([...OTHER]);
    const matching = await client.savePreferences([...STORED]);

    expectNothingNew(client, gate.stored, matching);
  });
});
