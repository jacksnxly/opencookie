import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  type ConsentReceipt,
  type ConsentRuntimeDecisionResult,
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

// Accept all can already be activated, and still be reconciling, when a later
// choice of that same decision is staged. The activated grant finishes: its
// receipt is sent and its caller keeps its own result.

const BOTH = ["advertising", "analytics"] as const;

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

/** Writes and conditional removals can be refused and allowed again. */
function gatedStore(): {
  readonly allowClears: (open: boolean) => void;
  readonly allowWrites: (open: boolean) => void;
  readonly store: DecisionStore;
  readonly stored: () => PersistedConsentState | null;
} {
  let durable: PersistedConsentState | null = null;
  let writes = true;
  let clears = true;
  return {
    allowClears: (open) => {
      clears = open;
    },
    allowWrites: (open) => {
      writes = open;
    },
    store: {
      clear: () => {
        durable = null;
        return Promise.resolve();
      },
      clearIfCurrent: (expected) => {
        if (!clears) return Promise.reject(new Error("clear unavailable"));
        if (durable === null) return Promise.resolve("cleared" as const);
        if (!statesEqual(durable, expected)) {
          return Promise.resolve("conflict" as const);
        }
        durable = null;
        return Promise.resolve("cleared" as const);
      },
      compareAndSet: (expected, candidate) => {
        if (!writes) return Promise.reject(new Error("write unavailable"));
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

/** Holds the next reconcile call, then lets later calls through. */
function heldReconcile() {
  let holding = false;
  let entered = 0;
  let releaseHold = (): void => undefined;
  let gate = Promise.resolve();
  return {
    entered: () => entered,
    hold(): void {
      holding = true;
      entered = 0;
      gate = new Promise<void>((resolve) => {
        releaseHold = resolve;
      });
    },
    port: (): Promise<void> => {
      if (!holding) return Promise.resolve();
      holding = false;
      entered += 1;
      return gate;
    },
    release: () => {
      releaseHold();
    },
  };
}

function codes(result: ConsentRuntimeDecisionResult): readonly string[] {
  return "diagnostics" in result
    ? result.diagnostics.map((diagnostic) => diagnostic.code)
    : [];
}

function brief(receipt: ConsentReceipt) {
  return {
    method: receipt.method,
    status: receipt.persistenceStatus,
    transitionId: receipt.transitionId,
  };
}

async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (done()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
  throw new Error("The held reconcile did not start.");
}

async function flush(): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

function openCookie(
  store: DecisionStore,
  reconcile: () => Promise<void>,
  receipts: ConsentReceipt[],
): OpenCookie {
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => 2_000,
    receipt: (receipt) => {
      receipts.push(receipt);
      return Promise.resolve();
    },
    reconcile,
    ...runtimePolicy(),
    store,
  });
}

describe("a same choice after a grant that has already activated", () => {
  it("sends the activated Accept all receipt when the later choice cannot remove it", async () => {
    const gate = gatedStore();
    const reconcile = heldReconcile();
    const receipts: ConsentReceipt[] = [];
    const client = openCookie(gate.store, reconcile.port, receipts);
    await client.initialize();

    reconcile.hold();
    const first = client.acceptAll();
    await until(() => reconcile.entered() > 0);
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([...BOTH]);
    gate.allowWrites(false);
    gate.allowClears(false);
    await expect(client.rejectAll()).resolves.toMatchObject({
      diagnostics: [
        { code: "denial-persistence-failed" },
        { code: "denial-clear-failed" },
      ],
      outcome: "degraded",
    });
    const second = client.acceptAll();
    await flush();
    reconcile.release();
    const [activated, failed] = await Promise.all([first, second]);
    await flush();

    expect({
      codes: codes(activated),
      outcome: activated.outcome,
      receipts: receipts.map(brief),
    }).toEqual({
      codes: [],
      outcome: "committed",
      receipts: [
        {
          method: "reject-all",
          status: "failed",
          transitionId: "transition-3",
        },
        {
          method: "accept-all",
          status: "confirmed",
          transitionId:
            activated.outcome === "committed"
              ? activated.transition.transitionId
              : "missing",
        },
      ],
    });

    gate.allowWrites(true);
    gate.allowClears(true);
    await expect(client.retryPendingGrant()).resolves.toMatchObject({
      outcome: "committed",
    });
    await flush();
    expect(failed).toMatchObject({
      diagnostics: [
        { code: "grant-write-failed" },
        { code: "grant-clear-failed" },
      ],
      outcome: "pending",
    });
    expect(gate.stored()?.record?.method).toBe("accept-all");
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([...BOTH]);
  });

  it("sends the activated grant's receipt when the rejection can remove it", async () => {
    const gate = gatedStore();
    const reconcile = heldReconcile();
    const receipts: ConsentReceipt[] = [];
    const client = openCookie(gate.store, reconcile.port, receipts);
    await client.initialize();

    reconcile.hold();
    const first = client.acceptAll();
    await until(() => reconcile.entered() > 0);
    gate.allowWrites(false);
    await expect(client.rejectAll()).resolves.toMatchObject({
      diagnostics: [{ code: "denial-persistence-failed" }],
      outcome: "degraded",
    });
    gate.allowWrites(true);
    const second = client.acceptAll();
    await flush();
    reconcile.release();
    const [activated, saved] = await Promise.all([first, second]);
    await flush();

    expect(activated).toMatchObject({
      diagnostics: [
        { code: "grant-activation-conflict" },
        { code: "grant-superseded" },
      ],
      outcome: "invalidated",
    });
    expect(saved).toMatchObject({ outcome: "committed" });
    expect(receipts.map(brief)).toEqual([
      { method: "reject-all", status: "failed", transitionId: "transition-3" },
      {
        method: "accept-all",
        status: "confirmed",
        transitionId: "transition-2",
      },
      {
        method: "accept-all",
        status: "confirmed",
        transitionId:
          saved.outcome === "committed"
            ? saved.transition.transitionId
            : "missing",
      },
    ]);
    expect(gate.stored()?.record?.method).toBe("accept-all");
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([...BOTH]);
  });
});
