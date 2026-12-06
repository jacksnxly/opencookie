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

// A missing read keeps the purposes the page already showed when adopting the
// page's own wider record, and a stored decision from another tab is published
// as that decision once the read sees it.

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "advertising" }, { id: "analytics" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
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
  return {
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: catalogue.policy,
      policyVersion: "policy-1",
    }),
    resourcePolicy: resources.resourcePolicy,
  };
}

function statesEqual(
  left: PersistedConsentState | null,
  right: PersistedConsentState | null,
) {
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

function tick() {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function turns(count: number) {
  for (let turn = 0; turn < count; turn += 1) await tick();
}

function open(store: DecisionStore, name: string) {
  let sequence = 0;
  const now = 2_000;
  return createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${name}-${kind}-${String((sequence += 1))}`,
    now: () => now,
    ...runtimePolicy(),
    store,
  });
}

type Published = {
  readonly snapshot: OpenCookieSnapshot;
  readonly stored: boolean;
};

function watch(client: OpenCookie, stored: () => PersistedConsentState | null) {
  const published: Published[] = [];
  const stop = client.subscribe(() => {
    published.push({
      snapshot: client.getSnapshot(),
      stored: stored() !== null,
    });
  });
  return { published, stop };
}

describe("createOpenCookie missing-store routes", () => {
  it("does not widen a partial page when a missing read adopts its record", async () => {
    const memory = memoryStore();
    let writes = true;
    let holdClear = false;
    let releaseClear = () => {};
    const heldClear = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    const client = open(
      {
        clear: () => memory.store.clear(),
        clearIfCurrent: (expected) => {
          const result = memory.store.clearIfCurrent(expected);
          return holdClear
            ? result.then(async (status) => {
                await heldClear;
                return status;
              })
            : result;
        },
        compareAndSet: (expected, candidate) =>
          writes
            ? memory.store.compareAndSet(expected, candidate)
            : Promise.reject(new Error("write unavailable")),
        read: () => memory.store.read(),
      },
      "page",
    );
    const seen = watch(client, memory.stored);
    await client.initialize();
    await client.savePreferences(["advertising", "analytics"]);
    writes = false;
    holdClear = true;
    const narrower = client.savePreferences(["analytics"]);
    for (let turn = 0; turn < 30; turn += 1) {
      const snapshot = client.getSnapshot();
      const permitted = snapshot.runtime.permittedPurposeIds;
      if (
        permitted.length === 1 &&
        permitted[0] === "analytics" &&
        snapshot.lastPersistenceStatus === "pending"
      ) {
        break;
      }
      await tick();
    }
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    await memory.store.clear();
    const reading = client.acceptAll();
    for (let turn = 0; turn < 20; turn += 1) {
      if (
        seen.published.some(
          (entry) =>
            !entry.stored &&
            entry.snapshot.runtime.permittedPurposeIds.includes("analytics"),
        )
      ) {
        break;
      }
      await tick();
    }
    releaseClear();
    await Promise.allSettled([narrower, reading]);
    await turns(2);
    seen.stop();

    const whileEmpty = seen.published.filter((entry) => !entry.stored);
    expect(
      whileEmpty.some((entry) =>
        entry.snapshot.runtime.permittedPurposeIds.includes("analytics"),
      ),
    ).toBe(true);
    expect(
      whileEmpty.some((entry) =>
        entry.snapshot.runtime.permittedPurposeIds.includes("advertising"),
      ),
    ).toBe(false);
    expect(
      whileEmpty.some(
        (entry) => entry.snapshot.lastPersistenceStatus === "confirmed",
      ),
    ).toBe(false);
  });

  it("publishes another tab's wider decision as confirmed", async () => {
    const memory = memoryStore();
    let failNext = false;
    const store: DecisionStore = {
      clear: () => memory.store.clear(),
      clearIfCurrent: (expected) => memory.store.clearIfCurrent(expected),
      compareAndSet: (expected, candidate) => {
        if (failNext) {
          failNext = false;
          return Promise.reject(new Error("write unavailable"));
        }
        return memory.store.compareAndSet(expected, candidate);
      },
      read: () => memory.store.read(),
    };
    const page = open(store, "page");
    const other = open(store, "other");
    const seen = watch(page, memory.stored);
    await page.initialize();
    await page.savePreferences(["analytics"]);
    failNext = true;
    const failed = page.acceptAll();
    await turns(4);
    expect(page.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(page.getSnapshot().pendingGrant).toBeDefined();
    await other.initialize();
    await other.acceptAll();
    expect(other.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "advertising",
      "analytics",
    ]);
    const fromRead = seen.published.length;
    const reading = page.acceptAll();
    await Promise.allSettled([failed, reading]);
    await turns(2);
    seen.stop();

    const confirmed = seen.published
      .slice(fromRead)
      .find((entry) => entry.snapshot.lastPersistenceStatus === "confirmed");
    expect(confirmed?.stored).toBe(true);
    expect(confirmed?.snapshot.runtime.permittedPurposeIds).toEqual([
      "advertising",
      "analytics",
    ]);
  });
});
