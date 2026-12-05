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

// A page whose stored decision was confirmed, then lost a narrower save,
// still permits only what that save kept. A later choice that matches the
// confirmed record is a grant of the purposes the page does not already
// permit, and a failed write adds none of them.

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

function gatedStore(initial: PersistedConsentState | null): {
  readonly closeWrites: () => void;
  readonly openWrites: () => void;
  readonly readBacks: () => number;
  readonly store: DecisionStore;
  readonly stored: () => PersistedConsentState | null;
} {
  const memory = exactStateStore(initial);
  let open = false;
  let readBacks = 0;
  let wroteRecord = false;
  return {
    closeWrites: () => {
      open = false;
    },
    openWrites: () => {
      open = true;
    },
    readBacks: () => readBacks,
    store: {
      clear: () => memory.store.clear(),
      clearIfCurrent: (expected) => memory.store.clearIfCurrent(expected),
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

async function loadConfirmed() {
  const stored = await storedGranular();
  let now = 2_000;
  const gate = gatedStore(stored);
  gate.openWrites();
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
    gate,
  };
}

async function failNarrower(page: Awaited<ReturnType<typeof loadConfirmed>>) {
  await expect(
    page.client.savePreferences([...NARROWED]),
  ).resolves.toMatchObject({
    diagnostics: [{ code: "grant-write-failed" }],
    outcome: "pending",
  });
  expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
    ...NARROWED,
  ]);
  expect(page.gate.stored()).toBeNull();
}

describe("a same choice after a failed narrowing on a confirmed page", () => {
  it("keeps the narrowed purposes when Accept all fails", async () => {
    const page = await loadConfirmed();
    await failNarrower(page);

    const failed = await page.client.acceptAll();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);
    expect(page.client.getSnapshot().grantActivation).toBe("pending");
    expect(failed).toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(page.client.getSnapshot().lastPersistenceStatus).toBe("pending");
    expect(page.gate.stored()).toBeNull();
  });

  it("keeps the narrowed purposes when the same granular choice fails", async () => {
    const page = await loadConfirmed();
    await failNarrower(page);

    const failed = await page.client.savePreferences([...GRANTED]);

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);
    expect(page.client.getSnapshot().grantActivation).toBe("pending");
    expect(failed).toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(page.client.getSnapshot().lastPersistenceStatus).toBe("pending");
    expect(page.gate.stored()).toBeNull();
  });

  it("keeps the narrowed purposes when Accept all follows a repeated narrower save", async () => {
    const page = await loadConfirmed();
    await failNarrower(page);
    await expect(
      page.client.savePreferences([...NARROWED]),
    ).resolves.toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);

    const failed = await page.client.acceptAll();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);
    expect(page.client.getSnapshot().grantActivation).toBe("pending");
    expect(failed).toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(page.client.getSnapshot().lastPersistenceStatus).toBe("pending");
    expect(page.gate.stored()).toBeNull();
  });

  it("keeps the narrowed purposes when Accept all follows a refresh", async () => {
    const page = await loadConfirmed();
    await failNarrower(page);
    await page.client.refresh();
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);

    const failed = await page.client.acceptAll();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);
    expect(page.client.getSnapshot().grantActivation).toBe("pending");
    expect(failed).toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(page.client.getSnapshot().lastPersistenceStatus).toBe("pending");
    expect(page.gate.stored()).toBeNull();
  });

  it("keeps the narrowed purposes when Accept all follows a failed retry", async () => {
    const page = await loadConfirmed();
    await failNarrower(page);
    await expect(page.client.retryPendingGrant()).resolves.toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);

    const failed = await page.client.acceptAll();

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);
    expect(page.client.getSnapshot().grantActivation).toBe("pending");
    expect(failed).toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(page.client.getSnapshot().lastPersistenceStatus).toBe("pending");
    expect(page.gate.stored()).toBeNull();
  });

  it("permits both only after a later Accept all is stored and read back", async () => {
    const page = await loadConfirmed();
    await failNarrower(page);
    const failed = await page.client.acceptAll();
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      ...NARROWED,
    ]);
    expect(page.client.getSnapshot().grantActivation).toBe("pending");
    expect(failed).toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(page.gate.stored()).toBeNull();

    page.advance();
    page.gate.openWrites();
    const recovered = await page.client.acceptAll();

    expect(recovered).toMatchObject({ outcome: "committed" });
    expect(page.gate.readBacks()).toBeGreaterThan(0);
    expect(page.gate.stored()?.pendingGrant).toBeUndefined();
    expect(page.gate.stored()?.record?.decisions).toEqual({
      advertising: "granted",
      analytics: "granted",
    });
    expect(page.client.getSnapshot()).toMatchObject({
      grantActivation: "active",
      lastPersistenceStatus: "confirmed",
      runtime: { permittedPurposeIds: [...GRANTED] },
    });
  });

  it("permits nothing when Accept all fails after a failed rejection", async () => {
    const page = await loadConfirmed();
    await failNarrower(page);
    await expect(page.client.rejectAll()).resolves.toMatchObject({
      diagnostics: [{ code: "denial-persistence-failed" }],
      outcome: "degraded",
    });
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);

    const failed = await page.client.acceptAll();

    expect(failed.outcome).toBe("pending");
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });
});
