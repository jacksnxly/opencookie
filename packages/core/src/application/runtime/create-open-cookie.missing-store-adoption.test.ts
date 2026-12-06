import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  type DecisionStore,
  type OpenCookie,
  type PersistedConsentState,
  type RegionProfileOptions,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// A command can read the store as missing while the page still holds a record
// the store no longer has. That read is not the page's own record: nothing is
// permitted until a later write is stored and read back.

const GRANTED = ["advertising", "analytics"] as const;
const OPT_OUT: RegionProfileOptions = {
  optOutPurposeIds: ["analytics"],
  optOutRegions: ["US"],
  region: "US-CA",
};

type Decision = Awaited<ReturnType<OpenCookie["acceptAll"]>>;

type HeldWrite = {
  done: boolean;
  fail: () => void;
  pass: () => void;
};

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

function memoryStore(initial: PersistedConsentState | null = null) {
  let durable = initial;
  const store: DecisionStore = {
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
  };
  return { store, stored: () => durable };
}

function tick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function turns(count: number): Promise<void> {
  for (let turn = 0; turn < count; turn += 1) await tick();
}

/**
 * A memory store whose `compareAndSet` can be held, then failed or let
 * through. Writes are refused until `allowWrites`. Holding takes over from
 * that switch until `stopHolding`.
 */
function holdingStore(initial: PersistedConsentState | null) {
  const memory = memoryStore(initial);
  const held: HeldWrite[] = [];
  let hold = false;
  let writes = false;

  const pending = () => held.find((entry) => !entry.done);

  const store: DecisionStore = {
    clear: () => memory.store.clear(),
    clearIfCurrent: (expected) => memory.store.clearIfCurrent(expected),
    compareAndSet: (expected, candidate) => {
      if (hold) {
        return new Promise((resolve, reject) => {
          const entry: HeldWrite = {
            done: false,
            fail: () => undefined,
            pass: () => undefined,
          };
          entry.fail = () => {
            if (entry.done) return;
            entry.done = true;
            reject(new Error("write unavailable"));
          };
          entry.pass = () => {
            if (entry.done) return;
            entry.done = true;
            resolve(memory.store.compareAndSet(expected, candidate));
          };
          held.push(entry);
        });
      }
      return writes
        ? memory.store.compareAndSet(expected, candidate)
        : Promise.reject(new Error("write unavailable"));
    },
    read: () => memory.store.read(),
  };

  return {
    allowWrites(): void {
      writes = true;
    },
    failOutstanding(): void {
      for (const entry of [...held]) entry.fail();
    },
    holdWrites(): void {
      hold = true;
    },
    refuseWrites(): void {
      writes = false;
    },
    stopHolding(): void {
      hold = false;
    },
    store,
    stored: memory.stored,
    async failNext(): Promise<void> {
      const next = await this.untilPending(20);
      next.fail();
      await turns(3);
    },
    async untilPending(limit = 50): Promise<HeldWrite> {
      for (let turn = 0; turn < limit && pending() === undefined; turn += 1) {
        await tick();
      }
      const next = pending();
      if (next === undefined) {
        throw new Error("The held write did not start.");
      }
      return next;
    },
  };
}

function openCookie(
  store: DecisionStore,
  now: () => number,
  regionProfile?: RegionProfileOptions,
): OpenCookie {
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now,
    ...runtimePolicy(),
    ...(regionProfile === undefined ? {} : { regionProfile }),
    store,
  });
}

/** The decision an earlier visit stored through a real client. */
async function storedGrant(
  regionProfile?: RegionProfileOptions,
): Promise<PersistedConsentState> {
  const memory = memoryStore();
  const client = openCookie(memory.store, () => 1_000, regionProfile);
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

function expectBlocked(client: OpenCookie): void {
  expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  expect(client.getSnapshot().grantActivation).not.toBe("active");
}

function expectWriteFailed(result: Decision): void {
  expect(result).toMatchObject({
    diagnostics: [{ code: "grant-write-failed" }],
    outcome: "pending",
  });
}

function expectCounted(
  client: OpenCookie,
  stored: PersistedConsentState | null,
) {
  expect(stored?.record?.method).toBe("accept-all");
  expect(client.getSnapshot()).toMatchObject({
    grantActivation: "active",
    lastPersistenceStatus: "confirmed",
    runtime: { permittedPurposeIds: [...GRANTED] },
  });
}

describe("an empty store is never adopted as the page's own record", () => {
  it("permits nothing when two Accept all writes fail on a stuck restore", async () => {
    const gate = holdingStore(await storedGrant());
    const client = openCookie(gate.store, () => 2_000);
    await client.initialize();
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "pending",
      pendingGrant: { phase: "persistence" },
      runtime: { permittedPurposeIds: [] },
    });
    expect(gate.stored()?.record?.method).toBe("granular");

    gate.holdWrites();
    const first = client.acceptAll();
    await gate.untilPending();
    const second = client.acceptAll();
    await turns(2);
    try {
      await gate.failNext();
      expectBlocked(client);
      expect(gate.stored()).toBeNull();

      await gate.failNext();
      expectBlocked(client);
      expect(gate.stored()).toBeNull();

      gate.stopHolding();
      const results = await Promise.all([first, second]);
      await tick();
      expectBlocked(client);
      expect(gate.stored()).toBeNull();
      expectWriteFailed(results[1]);

      gate.allowWrites();
      const retried = await client.retryPendingGrant();
      await tick();
      expect(retried).toMatchObject({ outcome: "committed" });
      expectCounted(client, gate.stored());
    } finally {
      gate.stopHolding();
      gate.failOutstanding();
      await Promise.allSettled([first, second]);
    }
  });

  it("permits nothing after the first failure when the second Accept all is stored", async () => {
    const gate = holdingStore(await storedGrant());
    const client = openCookie(gate.store, () => 2_000);
    await client.initialize();
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "pending",
      runtime: { permittedPurposeIds: [] },
    });

    gate.holdWrites();
    const first = client.acceptAll();
    await gate.untilPending();
    const second = client.acceptAll();
    await turns(2);
    try {
      await gate.failNext();
      expectBlocked(client);
      expect(gate.stored()).toBeNull();

      gate.allowWrites();
      const next = await gate.untilPending();
      gate.stopHolding();
      next.pass();
      const results = await Promise.all([first, second]);
      await tick();
      expect(results[1]).toMatchObject({ outcome: "committed" });
      expectCounted(client, gate.stored());
    } finally {
      gate.stopHolding();
      gate.failOutstanding();
      await Promise.allSettled([first, second]);
    }
  });

  it("keeps an opt-out objection from permitting a purpose", async () => {
    const gate = holdingStore(await storedGrant(OPT_OUT));
    const client = openCookie(gate.store, () => 2_000, OPT_OUT);
    await client.initialize();
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "pending",
      runtime: { permittedPurposeIds: [] },
    });

    gate.holdWrites();
    const accept = client.acceptAll();
    await gate.untilPending();
    const published: string[][] = [];
    const stop = client.subscribe(() => {
      published.push([...client.getSnapshot().runtime.permittedPurposeIds]);
    });
    const reject = client.rejectAll();
    await turns(2);
    try {
      await gate.failNext();
      await gate.failNext();
      gate.stopHolding();
      const results = await Promise.all([accept, reject]);
      await tick();
      stop();

      for (const purposes of published) {
        expect(purposes).toEqual([]);
      }
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect(results[1]).toMatchObject({
        diagnostics: [{ code: "denial-persistence-failed" }],
        outcome: "degraded",
      });
      expect(gate.stored()).toBeNull();
    } finally {
      gate.stopHolding();
      gate.failOutstanding();
      await Promise.allSettled([accept, reject]);
    }
  });

  it("permits nothing when another tab removes the decision", async () => {
    const gate = holdingStore(await storedGrant());
    gate.allowWrites();
    const client = openCookie(gate.store, () => 2_000);
    await client.initialize();
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "active",
      lastPersistenceStatus: "confirmed",
      runtime: { permittedPurposeIds: [...GRANTED] },
    });
    gate.refuseWrites();
    gate.holdWrites();

    const first = client.savePreferences(["analytics"]);
    await gate.untilPending();
    await gate.store.clear();
    const adoption = client.adoptStoredDecision?.();
    if (adoption === undefined) {
      throw new Error("The page must adopt another tab's store.");
    }
    const second = client.savePreferences(["analytics"]);
    await turns(2);
    try {
      await gate.failNext();
      gate.stopHolding();
      gate.failOutstanding();
      const results = await Promise.all([first, second]);
      const adopted = await adoption;
      await tick();
      expectWriteFailed(results[0]);
      expectWriteFailed(results[1]);
      expect(adopted).not.toBe("adopted");
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect(gate.stored()).toBeNull();
    } finally {
      gate.stopHolding();
      gate.failOutstanding();
      await Promise.allSettled([first, second, adoption]);
    }
  });

  it("permits a first visit only after the retried Accept all is stored", async () => {
    const gate = holdingStore(null);
    const client = openCookie(gate.store, () => 1_000);
    await client.initialize();

    const failed = await client.acceptAll();
    expectWriteFailed(failed);
    expectBlocked(client);
    expect(gate.stored()).toBeNull();

    gate.allowWrites();
    const retried = await client.retryPendingGrant();
    expect(retried).toMatchObject({ outcome: "committed" });
    expect(gate.stored()?.record?.method).toBe("accept-all");
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...GRANTED,
    ]);
  });
});
