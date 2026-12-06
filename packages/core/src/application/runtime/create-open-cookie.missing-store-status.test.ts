import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  type DecisionStore,
  type OpenCookie,
  type OpenCookieSnapshot,
  type PersistedConsentState,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// A missing read must not publish the page's record as confirmed. The page
// keeps the persistence status it showed before that read, and permits
// nothing more, until a later write is stored and read back.

const GRANTED = ["advertising", "analytics"] as const;

type HeldWrite = {
  done: boolean;
  fail: () => void;
  pass: () => void;
};

type ObservedSnapshot = {
  pendingGrant: OpenCookieSnapshot["pendingGrant"] | null;
  permittedPurposeIds: readonly string[];
  status: OpenCookieSnapshot["lastPersistenceStatus"];
  stored: boolean;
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
async function storedGrant(): Promise<PersistedConsentState> {
  const memory = memoryStore();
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

function observe(
  client: OpenCookie,
  stored: () => PersistedConsentState | null,
) {
  const published: ObservedSnapshot[] = [];
  const stop = client.subscribe(() => {
    const snapshot = client.getSnapshot();
    published.push({
      pendingGrant: snapshot.pendingGrant ?? null,
      permittedPurposeIds: [...snapshot.runtime.permittedPurposeIds],
      status: snapshot.lastPersistenceStatus,
      stored: stored() !== null,
    });
  });
  return { published, stop };
}

/** Nothing is confirmed or permitted while the store holds no decision. */
function expectUnconfirmed(published: readonly ObservedSnapshot[]): void {
  const counted = published.findIndex(
    (shot) =>
      shot.stored &&
      shot.status === "confirmed" &&
      shot.permittedPurposeIds.length > 0,
  );
  const before = counted < 0 ? published : published.slice(0, counted);
  for (const shot of before) {
    if (!shot.stored) {
      expect(shot.status).not.toBe("confirmed");
    }
    expect(shot.permittedPurposeIds).toEqual([]);
  }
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

describe("an empty store is never published as confirmed", () => {
  it("stays unconfirmed when both Accept all writes fail, until the retry is stored", async () => {
    const gate = holdingStore(await storedGrant());
    const client = openCookie(gate.store, () => 2_000);
    await client.initialize();
    const seen = observe(client, gate.stored);
    gate.holdWrites();
    const first = client.acceptAll();
    await gate.untilPending();
    const second = client.acceptAll();
    await turns(2);
    try {
      await gate.failNext();
      await gate.failNext();
      gate.stopHolding();
      await Promise.all([first, second]);
      await tick();
      expectUnconfirmed(seen.published);
      expect(gate.stored()).toBeNull();

      gate.allowWrites();
      const retried = await client.retryPendingGrant();
      await tick();
      expect(retried).toMatchObject({ outcome: "committed" });
      expectCounted(client, gate.stored());
    } finally {
      seen.stop();
      gate.stopHolding();
      gate.failOutstanding();
      await Promise.allSettled([first, second]);
    }
  });

  it("stays unconfirmed until the second Accept all is stored", async () => {
    const gate = holdingStore(await storedGrant());
    const client = openCookie(gate.store, () => 2_000);
    await client.initialize();
    const seen = observe(client, gate.stored);
    gate.holdWrites();
    const first = client.acceptAll();
    await gate.untilPending();
    const second = client.acceptAll();
    await turns(2);
    try {
      await gate.failNext();
      expect(gate.stored()).toBeNull();
      expectUnconfirmed(seen.published);

      gate.allowWrites();
      const next = await gate.untilPending();
      gate.stopHolding();
      next.pass();
      const results = await Promise.all([first, second]);
      await tick();
      expect(results[1]).toMatchObject({ outcome: "committed" });
      expectCounted(client, gate.stored());
      expectUnconfirmed(seen.published);
    } finally {
      seen.stop();
      gate.stopHolding();
      gate.failOutstanding();
      await Promise.allSettled([first, second]);
    }
  });
});
