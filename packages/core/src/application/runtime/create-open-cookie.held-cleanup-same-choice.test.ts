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

// A confirmed page can start a matching choice while its own failed
// narrower save is still removing the stored record. That choice is a
// grant of the purposes the page does not already permit, and a failed
// write adds none of them. A matching choice started while the narrower
// save's write is still in flight stays on the purposes that save keeps.

const GRANTED = ["advertising", "analytics"] as const;
const NARROWED = ["analytics"] as const;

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
  readonly readBacks: () => number;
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
  let readBacks = 0;
  let wroteRecord = false;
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
    readBacks: () => readBacks,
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
        return memory.store
          .compareAndSet(expected, candidate)
          .then((result) => {
            if (result.status === "written" && candidate.record !== undefined) {
              wroteRecord = true;
            }
            return result;
          });
      },
      read: () =>
        memory.store.read().then((result) => {
          if (watchReads) seenRead.resolve();
          if (
            wroteRecord &&
            result.status === "stored" &&
            result.state.record !== undefined
          ) {
            readBacks += 1;
          }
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

function heldWriteStore(initial: PersistedConsentState | null): {
  readonly closeWrites: () => void;
  readonly holdWrites: () => void;
  readonly openWrites: () => void;
  readonly releaseWrites: () => void;
  readonly store: DecisionStore;
  readonly stored: () => PersistedConsentState | null;
  readonly writeStarted: Promise<void>;
} {
  const memory = exactStateStore(initial);
  const started = deferred();
  const release = deferred();
  let open = false;
  let holding = false;
  return {
    closeWrites: () => {
      open = false;
    },
    holdWrites: () => {
      holding = true;
      open = false;
    },
    openWrites: () => {
      open = true;
      holding = false;
    },
    releaseWrites: () => {
      holding = false;
      release.resolve();
    },
    store: {
      clear: () => memory.store.clear(),
      clearIfCurrent: (expected) => memory.store.clearIfCurrent(expected),
      compareAndSet: async (expected, candidate) => {
        if (holding) {
          started.resolve();
          await release.promise;
        }
        if (!open) return Promise.reject(new Error("write unavailable"));
        return memory.store.compareAndSet(expected, candidate);
      },
      read: () => memory.store.read(),
    },
    stored: memory.stored,
    writeStarted: started.promise,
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
async function storedGranular(): Promise<PersistedConsentState> {
  const memory = exactStateStore();
  const client = openCookie(memory.store, () => 1_000);
  await client.initialize();
  const result = await client.savePreferences([...GRANTED]);
  const stored = memory.stored();
  if (
    result.outcome !== "committed" ||
    stored?.record?.method !== "granular" ||
    stored.record.decisions["advertising"] !== "granted" ||
    stored.record.decisions["analytics"] !== "granted"
  ) {
    throw new Error(
      "The earlier visit must store a granular grant of both purposes.",
    );
  }
  return stored;
}

async function loadConfirmed(
  gate: ReturnType<typeof heldCleanupStore> | ReturnType<typeof heldWriteStore>,
) {
  gate.openWrites();
  let now = 2_000;
  const client = openCookie(gate.store, () => now);
  await client.initialize();
  if (
    client.getSnapshot().grantActivation !== "active" ||
    client.getSnapshot().runtime.permittedPurposeIds.join() !== GRANTED.join()
  ) {
    throw new Error("The returning page must confirm the stored grant.");
  }
  gate.closeWrites();
  return {
    advance(): void {
      now += 1_000;
    },
    client,
  };
}

function expectKeptNarrow(
  client: OpenCookie,
  stored: () => PersistedConsentState | null,
  result: { readonly outcome: string },
) {
  expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
    ...NARROWED,
  ]);
  expect(client.getSnapshot().grantActivation).toBe("pending");
  expect(result).toMatchObject({
    diagnostics: [{ code: "grant-write-failed" }],
    outcome: "pending",
  });
  expect(client.getSnapshot().lastPersistenceStatus).toBe("pending");
  expect(stored()).toBeNull();
}

describe("a same choice during a failed narrowing's cleanup", () => {
  it("keeps the narrowed purposes when Accept all starts during cleanup", async () => {
    const gate = heldCleanupStore(await storedGranular());
    const page = await loadConfirmed(gate);
    gate.holdClears();

    const narrower = page.client.savePreferences([...NARROWED]);
    await gate.cleanupStarted;
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);

    const seen = gate.watchReads();
    const matching = page.client.acceptAll();
    await seen;
    gate.releaseClears();
    const narrowerResult = await narrower;
    const matchingResult = await matching;

    expectKeptNarrow(page.client, gate.stored, matchingResult);
    expect(narrowerResult.outcome).not.toBe("committed");
  });

  it("keeps the narrowed purposes when the same granular choice starts during cleanup", async () => {
    const gate = heldCleanupStore(await storedGranular());
    const page = await loadConfirmed(gate);
    gate.holdClears();

    const narrower = page.client.savePreferences([...NARROWED]);
    await gate.cleanupStarted;
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);

    const seen = gate.watchReads();
    const matching = page.client.savePreferences([...GRANTED]);
    await seen;
    gate.releaseClears();
    const narrowerResult = await narrower;
    const matchingResult = await matching;

    expectKeptNarrow(page.client, gate.stored, matchingResult);
    expect(narrowerResult.outcome).not.toBe("committed");
  });

  it("permits both only after a later Accept all is stored and read back", async () => {
    const gate = heldCleanupStore(await storedGranular());
    const page = await loadConfirmed(gate);
    gate.holdClears();

    const narrower = page.client.savePreferences([...NARROWED]);
    await gate.cleanupStarted;
    const seen = gate.watchReads();
    const matching = page.client.acceptAll();
    await seen;
    gate.releaseClears();
    const narrowerResult = await narrower;
    const matchingResult = await matching;

    expectKeptNarrow(page.client, gate.stored, matchingResult);
    expect(narrowerResult.outcome).not.toBe("committed");

    page.advance();
    gate.openWrites();
    const recovered = await page.client.acceptAll();

    expect(recovered).toMatchObject({ outcome: "committed" });
    expect(gate.readBacks()).toBeGreaterThan(0);
    expect(gate.stored()?.pendingGrant).toBeUndefined();
    expect(gate.stored()?.record?.decisions).toEqual({
      advertising: "granted",
      analytics: "granted",
    });
    expect(page.client.getSnapshot()).toMatchObject({
      grantActivation: "active",
      lastPersistenceStatus: "confirmed",
      runtime: { permittedPurposeIds: [...GRANTED] },
    });
  });

  it("keeps the narrowed purposes when Accept all starts during the failed write", async () => {
    const gate = heldWriteStore(await storedGranular());
    const page = await loadConfirmed(gate);
    gate.holdWrites();

    const narrower = page.client.savePreferences([...NARROWED]);
    await gate.writeStarted;
    gate.releaseWrites();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    const matching = page.client.acceptAll();

    await expect(narrower).resolves.toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    await expect(matching).resolves.toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);
    expect(gate.stored()).toBeNull();
  });
});
