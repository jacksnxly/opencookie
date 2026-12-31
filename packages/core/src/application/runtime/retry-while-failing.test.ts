import { expect, it } from "vitest";

import {
  createOpenCookie,
  type DecisionStore,
  type PersistedConsentState,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

const PURPOSES = ["analytics", "marketing"];
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function pause() {
  const entered = deferred();
  const release = deferred();
  return {
    entered: entered.promise,
    hold: () => {
      entered.resolve();
      return release.promise;
    },
    release: release.resolve,
  };
}

async function site() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({ purposes: PURPOSES.map((id) => ({ id })) }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const resources = defineResourcePolicy({
    policy: catalogue.policy,
    resources: [],
    services: [],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");

  let durable: PersistedConsentState | null = null;
  let concurrent = 0;
  const calls = { overlapping: false, stages: 0, writes: 0 };
  const ports: {
    beforeCleanup?: () => Promise<void>;
    beforeCorrection?: () => Promise<void>;
    beforeRead?: (
      state: PersistedConsentState | null,
    ) => Promise<void> | undefined;
    beforeStage?: () => Promise<void>;
    down: boolean;
    loseStagedChoice: boolean;
  } = { down: true, loseStagedChoice: false };
  const equal = (expected: PersistedConsentState | null) =>
    durable === null || expected === null
      ? durable === expected
      : persistedConsentStatesEqual(durable, expected);
  const store: DecisionStore = {
    clear: () => {
      durable = null;
      return Promise.resolve();
    },
    clearIfCurrent: async (expected) => {
      await ports.beforeCleanup?.();
      if (!equal(expected)) return "conflict";
      durable = null;
      return "cleared";
    },
    compareAndSet: async (expected, candidate) => {
      calls.writes += 1;
      concurrent += 1;
      calls.overlapping ||= concurrent > 1;
      try {
        if (candidate.pendingGrant?.kind === "decision") {
          calls.stages += 1;
          await ports.beforeStage?.();
          if (ports.down) throw new Error("The store is down.");
        }
        if (!equal(expected)) return { status: "conflict" };
        if (ports.loseStagedChoice && !candidate.pendingGrant) {
          durable = null;
          throw new Error("The store lost the staged choice.");
        }
        durable = candidate;
        return { status: "written" };
      } finally {
        concurrent -= 1;
      }
    },
    read: async () => {
      const state = durable;
      await ports.beforeRead?.(state);
      return state ? { state, status: "stored" } : { status: "missing" };
    },
  };
  let generated = 0;
  const page = createOpenCookie({
    broadcast: async ({ runtime }) => {
      if (!runtime.permittedPurposeIds.length) await ports.beforeCorrection?.();
    },
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String(++generated)}`,
    now: () => 1_000,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: catalogue.policy,
      policyVersion: "policy-1",
    }),
    resourcePolicy: resources.resourcePolicy,
    store,
  });
  await page.initialize();
  return {
    calls,
    page,
    ports,
    stored: () => durable,
    permitted: () => page.getSnapshot().runtime.permittedPurposeIds,
  };
}

const unsaved = {
  diagnostics: [{ code: "grant-write-failed" }],
  outcome: "pending",
};

it.each([
  ["the first failed save is being cleaned up", false, "cleanup", 1],
  ["the previous Retry is still trying its failing write", true, "write", 2],
  ["the store is being checked after a failed Retry write", true, "read", 2],
  ["the previous Retry's failed write is being cleaned up", true, "cleanup", 2],
  [
    "the first save has lost its staged choice and is still recovering",
    false,
    "activation",
    2,
  ],
  [
    "the previous Retry has lost its staged choice and is still recovering",
    true,
    "activation",
    3,
  ],
] as const)(
  "tries once more and saves when Retry is pressed while %s",
  async (_moment, afterRetry, phase, writes) => {
    const { calls, page, permitted, ports, stored } = await site();
    if (afterRetry)
      await expect(page.acceptAll()).resolves.toMatchObject(unsaved);
    const failure = pause();
    if (phase === "activation") {
      ports.down = false;
      ports.loseStagedChoice = true;
      ports.beforeCorrection = failure.hold;
    } else if (phase === "write" || phase === "read") {
      ports.beforeStage = async () => {
        if (phase === "write") await failure.hold();
        else ports.beforeRead = failure.hold;
        throw new Error("This write failed.");
      };
    } else {
      ports.beforeCleanup = failure.hold;
    }
    const running = afterRetry ? page.retryPendingGrant() : page.acceptAll();
    await failure.entered;
    // An activation rollback publishes the persistence alert during correction.
    await turn();

    expect(page.getSnapshot().pendingGrant?.phase).toBe("persistence");
    expect(calls.writes).toBe(writes);
    expect(permitted()).toEqual([]);
    const press = page.retryPendingGrant();
    await turn();
    expect(calls.writes).toBe(writes);
    delete ports.beforeRead;
    delete ports.beforeStage;
    ports.down = false;
    ports.loseStagedChoice = false;
    failure.release();

    await expect(running).resolves.toMatchObject(
      phase === "activation"
        ? {
            diagnostics: [{ code: "grant-activation-unconfirmed" }],
            outcome: "pending",
          }
        : unsaved,
    );
    await expect(press).resolves.toMatchObject({ outcome: "committed" });
    expect(calls.writes).toBe(writes + 2);
    expect(stored()?.record?.method).toBe("accept-all");
    expect(permitted()).toEqual(PURPOSES);
  },
);

it("writes nothing more when a second press joins a Retry that saves, and waits for readback before permitting anything", async () => {
  const { calls, page, permitted, ports, stored } = await site();
  await expect(page.acceptAll()).resolves.toMatchObject(unsaved);
  ports.down = false;
  const write = pause();
  const readback = pause();
  ports.beforeStage = write.hold;
  ports.beforeRead = (state) => state?.record && readback.hold();
  const first = page.retryPendingGrant();
  await write.entered;
  const second = page.retryPendingGrant();
  await turn();

  expect(calls.writes).toBe(2);
  expect(stored()).toBeNull();
  expect(permitted()).toEqual([]);
  write.release();
  await readback.entered;
  expect(calls.writes).toBe(3);
  expect(stored()?.record?.method).toBe("accept-all");
  expect(page.getSnapshot().record).toBeUndefined();
  expect(permitted()).toEqual([]);
  readback.release();

  for (const result of await Promise.all([first, second])) {
    expect(result.outcome).toBe("committed");
  }
  expect(calls.writes).toBe(3);
  expect(calls.overlapping).toBe(false);
  expect(permitted()).toEqual(PURPOSES);
});

it.each([
  ["refusal", "rejectAll", "reject-all"],
  ["withdrawal", "withdrawConsent", "withdrawal"],
] as const)(
  "keeps a later %s even after the failed Retry ends",
  async (_choice, act, method) => {
    const { calls, page, permitted, ports, stored } = await site();
    ports.down = false;
    await expect(page.savePreferences(["marketing"])).resolves.toMatchObject({
      outcome: "committed",
    });
    ports.down = true;
    await expect(page.acceptAll()).resolves.toMatchObject(unsaved);
    const cleanup = pause();
    ports.beforeCleanup = cleanup.hold;
    const retry = page.retryPendingGrant();
    await cleanup.entered;
    const second = page.retryPendingGrant();
    const terminal = page[act]();
    await turn();
    ports.down = false;
    cleanup.release();

    await expect(terminal).resolves.toMatchObject({ outcome: "committed" });
    expect(
      (await Promise.all([retry, second])).map(({ outcome }) => outcome),
    ).not.toContain("committed");
    expect(calls.stages).toBe(3);
    expect(stored()?.record?.method).toBe(method);
    expect(stored()?.pendingGrant).toBeUndefined();
    expect(permitted()).toEqual([]);
  },
);

it("keeps retries in order and stops after at most one more try per press when the store stays down", async () => {
  const { calls, page, permitted, ports, stored } = await site();
  await expect(page.acceptAll()).resolves.toMatchObject(unsaved);
  const write = pause();
  ports.beforeStage = write.hold;
  const first = page.retryPendingGrant();
  await write.entered;
  const second = page.retryPendingGrant();
  await turn();
  expect(calls.writes).toBe(2);
  write.release();

  for (const result of await Promise.all([first, second])) {
    expect(result).toMatchObject(unsaved);
  }
  const after = calls.writes;
  expect(after).toBeLessThanOrEqual(3);
  await expect(page.retryPendingGrant()).resolves.toMatchObject(unsaved);
  await turn();
  expect(calls.writes).toBe(after + 1);
  expect(calls.overlapping).toBe(false);
  expect(stored()).toBeNull();
  expect(permitted()).toEqual([]);
});
