import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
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

// A choice of the stored decision can be staged as a grant while an earlier
// attempt is still on the signal lane. The attempt it replaces is superseded
// at once: it never writes or activates, and its cleanup never removes the
// newer choice.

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

/** Writes can be refused and allowed again. Every successful write is recorded. */
function gatedStore(initial: PersistedConsentState) {
  const memory = exactStateStore(initial);
  const written: PersistedConsentState[] = [];
  let open = true;
  const store: DecisionStore = {
    clear: () => memory.store.clear(),
    clearIfCurrent: (expected) => memory.store.clearIfCurrent(expected),
    compareAndSet: (expected, candidate) => {
      if (!open) return Promise.reject(new Error("write unavailable"));
      return memory.store.compareAndSet(expected, candidate).then((result) => {
        if (result.status === "written") written.push(candidate);
        return result;
      });
    },
    read: () => memory.store.read(),
  };
  return {
    close: () => {
      open = false;
    },
    open: () => {
      open = true;
    },
    store,
    stored: memory.stored,
    written: () => written,
  };
}

function heldPort() {
  let holding = false;
  let entered = 0;
  let releaseHold = (): void => undefined;
  let gate = Promise.resolve();
  return {
    broadcast: (): Promise<void> => {
      if (!holding) return Promise.resolve();
      entered += 1;
      return gate;
    },
    entered: () => entered,
    hold(): void {
      holding = true;
      entered = 0;
      gate = new Promise<void>((resolve) => {
        releaseHold = () => {
          holding = false;
          resolve();
        };
      });
    },
    /** Later broadcasts proceed. The one already held stays pending. */
    passLater(): void {
      holding = false;
    },
    release: () => {
      releaseHold();
    },
  };
}

function openCookie(
  store: DecisionStore,
  now: () => number,
  broadcast: () => Promise<void>,
): OpenCookie {
  let sequence = 0;
  return createOpenCookie({
    broadcast,
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now,
    ...runtimePolicy(),
    store,
  });
}

async function storedChoice(
  granted: readonly string[],
): Promise<PersistedConsentState> {
  const memory = exactStateStore();
  const client = openCookie(
    memory.store,
    () => 1_000,
    () => Promise.resolve(),
  );
  await client.initialize();
  const result = await client.savePreferences(granted);
  const stored = memory.stored();
  if (result.outcome !== "committed" || stored?.record === undefined) {
    throw new Error("The earlier visit must store the choice.");
  }
  return stored;
}

async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (done()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
  throw new Error("The held broadcast did not start.");
}

async function flush(): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

function grantsAdvertising(state: PersistedConsentState): boolean {
  return state.record?.decisions["advertising"] === "granted";
}

function permitted(client: OpenCookie): readonly string[] {
  return client.getSnapshot().runtime.permittedPurposeIds;
}

function codes(result: ConsentRuntimeDecisionResult): readonly string[] {
  return "diagnostics" in result
    ? result.diagnostics.map((diagnostic) => diagnostic.code)
    : [];
}

describe("a same choice staged as a grant replaces the live attempts", () => {
  it("keeps the second Accept all after a stuck restore", async () => {
    const gate = gatedStore(await storedChoice([...BOTH]));
    const port = heldPort();
    gate.close();
    const client = openCookie(gate.store, () => 2_000, port.broadcast);
    await client.initialize();

    port.hold();
    const narrower = client.savePreferences(["analytics"]);
    await until(() => port.entered() > 0);
    port.passLater();
    const first = client.acceptAll();
    await flush();
    gate.open();
    const second = client.acceptAll();
    await flush();

    expect(permitted(client)).toEqual([]);

    port.release();
    const saved = await second;
    await Promise.all([narrower, first]);
    await flush();

    expect({
      activation: client.getSnapshot().grantActivation,
      codes: codes(saved),
      outcome: saved.outcome,
      permitted: permitted(client),
      status: client.getSnapshot().lastPersistenceStatus,
      stored: gate.stored()?.record?.decisions ?? null,
      pending: gate.stored()?.pendingGrant,
    }).toEqual({
      activation: "active",
      codes: [],
      outcome: "committed",
      pending: undefined,
      permitted: [...BOTH],
      status: "confirmed",
      stored: { advertising: "granted", analytics: "granted" },
    });
  });

  it("keeps the stored analytics choice when it is saved again", async () => {
    const seeded = await storedChoice(["analytics"]);
    const seed = seeded.record;
    if (seed === undefined) throw new Error("The seed record must exist.");
    const gate = gatedStore(seeded);
    const port = heldPort();
    const client = openCookie(gate.store, () => 2_000, port.broadcast);
    await client.initialize();
    const seen: string[][] = [Array.from(permitted(client))];

    port.hold();
    const widening = client.savePreferences([...BOTH]);
    await until(() => port.entered() > 0);
    port.passLater();
    seen.push(Array.from(permitted(client)));
    gate.close();
    const r1 = client.savePreferences(["analytics"]);
    await flush();
    seen.push(Array.from(permitted(client)));
    gate.open();
    const r2 = client.savePreferences(["analytics"]);
    await flush();
    seen.push(Array.from(permitted(client)));

    port.release();
    const [widened, failed, saved] = await Promise.all([widening, r1, r2]);
    await flush();
    seen.push(Array.from(permitted(client)));

    expect({
      codes: codes(saved),
      outcome: saved.outcome,
      permitted: permitted(client),
      stored: gate.stored(),
    }).toEqual({
      codes: [],
      outcome: "committed",
      permitted: ["analytics"],
      stored: { record: seed },
    });
    expect(failed).toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(widened).toMatchObject({
      diagnostics: [
        { code: "grant-activation-conflict" },
        { code: "grant-superseded" },
      ],
      outcome: "invalidated",
    });
    expect(gate.stored()).toEqual({ record: seed });
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "active",
      lastPersistenceStatus: "confirmed",
      runtime: { permittedPurposeIds: ["analytics"] },
    });
    expect(seen.every((ids) => !ids.includes("advertising"))).toBe(true);
  });

  it("does not let a replaced widening grant write advertising", async () => {
    const gate = gatedStore(await storedChoice(["analytics"]));
    const port = heldPort();
    const client = openCookie(gate.store, () => 2_000, port.broadcast);
    await client.initialize();
    const seen: string[][] = [Array.from(permitted(client))];

    port.hold();
    const widening = client.savePreferences([...BOTH]);
    await until(() => port.entered() > 0);
    port.passLater();
    seen.push(Array.from(permitted(client)));
    gate.close();
    const writtenBeforeRepick = gate.written().length;
    const rechoice = client.savePreferences(["analytics"]);
    await flush();
    seen.push(Array.from(permitted(client)));
    gate.open();
    port.release();
    const [widened, failed] = await Promise.all([widening, rechoice]);
    await flush();
    seen.push(Array.from(permitted(client)));

    expect(
      gate
        .written()
        .slice(writtenBeforeRepick)
        .filter(grantsAdvertising)
        .map((state) => state.record?.decisions),
    ).toEqual([]);
    expect(widened).toMatchObject({
      diagnostics: [
        { code: "grant-activation-conflict" },
        { code: "grant-superseded" },
      ],
      outcome: "invalidated",
    });
    expect(failed).toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(permitted(client)).toEqual([]);
    expect(seen.every((ids) => !ids.includes("advertising"))).toBe(true);
  });

  it("supersedes a widening grant whose re-choice cannot be written", async () => {
    const gate = gatedStore(await storedChoice(["analytics"]));
    const port = heldPort();
    const client = openCookie(gate.store, () => 2_000, port.broadcast);
    await client.initialize();

    port.hold();
    const widening = client.savePreferences([...BOTH]);
    await until(() => port.entered() > 0);
    port.passLater();
    gate.close();
    const writtenBeforeRepick = gate.written().length;
    const rechoice = client.savePreferences(["analytics"]);
    await flush();
    expect(permitted(client)).toEqual([]);

    port.release();
    const [widened, failed] = await Promise.all([widening, rechoice]);
    await flush();

    expect(widened).toMatchObject({
      diagnostics: [
        { code: "grant-activation-conflict" },
        { code: "grant-superseded" },
      ],
      outcome: "invalidated",
    });
    expect(failed).toMatchObject({
      diagnostics: [{ code: "grant-write-failed" }],
      outcome: "pending",
    });
    expect(permitted(client)).toEqual([]);
    expect(
      gate.written().slice(writtenBeforeRepick).some(grantsAdvertising),
    ).toBe(false);
    const stored = gate.stored();
    expect(stored !== null && grantsAdvertising(stored)).toBe(false);
  });
});
