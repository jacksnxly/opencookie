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

// A Reject all can be reserving, its store read not yet back, while another
// choice fails to save. Removals still work. The failed choice keeps exactly
// what the page already permitted, which here is nothing, and nothing is stored.

const GRANTED = ["advertising", "analytics"] as const;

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

function fullBrowserStore(initial: PersistedConsentState): {
  readonly closeWrites: () => void;
  readonly openWrites: () => void;
  readonly readBacks: () => number;
  readonly releaseRead: () => void;
  readonly store: DecisionStore;
  readonly stored: () => PersistedConsentState | null;
  readonly holdNextRead: () => Promise<void>;
} {
  const memory = exactStateStore(initial);
  let writes = true;
  let holdNext = false;
  let readBacks = 0;
  let wroteRecord = false;
  let release = (): void => undefined;
  let started = (): void => undefined;
  return {
    closeWrites: () => {
      writes = false;
    },
    holdNextRead: () => {
      holdNext = true;
      return new Promise<void>((resolve) => {
        started = resolve;
      });
    },
    openWrites: () => {
      writes = true;
    },
    readBacks: () => readBacks,
    releaseRead: () => {
      release();
    },
    store: {
      clear: () => memory.store.clear(),
      clearIfCurrent: (expected) => memory.store.clearIfCurrent(expected),
      compareAndSet: (expected, candidate) => {
        if (!writes) return Promise.reject(new Error("write unavailable"));
        return memory.store
          .compareAndSet(expected, candidate)
          .then((result) => {
            if (result.status === "written" && candidate.record !== undefined) {
              wroteRecord = true;
            }
            return result;
          });
      },
      read: () => {
        const finish = (result: Awaited<ReturnType<DecisionStore["read"]>>) => {
          if (
            wroteRecord &&
            result.status === "stored" &&
            result.state.record !== undefined
          ) {
            readBacks += 1;
          }
          return result;
        };
        if (!holdNext) return memory.store.read().then(finish);
        holdNext = false;
        started();
        return new Promise((resolve) => {
          release = () => {
            resolve(memory.store.read().then(finish));
          };
        });
      },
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
async function storedGrant(): Promise<PersistedConsentState> {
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

async function failingChoiceWhileReserving(options: {
  readonly narrower: boolean;
  readonly stuck: boolean;
  readonly choose: (
    client: OpenCookie,
  ) => Promise<{ readonly outcome: string }>;
}) {
  const gate = fullBrowserStore(await storedGrant());
  let now = 2_000;
  if (options.stuck) gate.closeWrites();
  const client = openCookie(gate.store, () => now);
  await client.initialize();
  gate.closeWrites();
  if (options.narrower) {
    await expect(client.savePreferences(["analytics"])).resolves.toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(gate.stored()).toBeNull();
  }
  const readHeld = gate.holdNextRead();
  const reject = client.rejectAll();
  await readHeld;
  expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);

  const failed = await options.choose(client);
  expectNothingNew(client, gate.stored, failed);

  gate.releaseRead();
  await expect(reject).resolves.toMatchObject({ outcome: "unchanged" });
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  expectNothingNew(client, gate.stored, failed);

  return {
    advance(): void {
      now += 1_000;
    },
    client,
    gate,
  };
}

describe("a failed grant while Reject all is reserving", () => {
  it("permits nothing when Accept all fails on a stuck restore", async () => {
    await failingChoiceWhileReserving({
      choose: (client) => client.acceptAll(),
      narrower: true,
      stuck: true,
    });
  });

  it("permits nothing when Accept all fails after a confirmed load", async () => {
    await failingChoiceWhileReserving({
      choose: (client) => client.acceptAll(),
      narrower: true,
      stuck: false,
    });
  });

  it("permits nothing when a different grant fails after a confirmed load", async () => {
    await failingChoiceWhileReserving({
      choose: (client) => client.savePreferences(["advertising"]),
      narrower: true,
      stuck: false,
    });
  });

  it("permits nothing when a different grant fails on a stuck restore", async () => {
    await failingChoiceWhileReserving({
      choose: (client) => client.savePreferences(["advertising"]),
      narrower: false,
      stuck: true,
    });
  });

  it("permits the retried choice only after it is stored and read back", async () => {
    const page = await failingChoiceWhileReserving({
      choose: (client) => client.acceptAll(),
      narrower: true,
      stuck: false,
    });
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);

    page.advance();
    page.gate.openWrites();
    const recovered = await page.client.retryPendingGrant();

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
});
