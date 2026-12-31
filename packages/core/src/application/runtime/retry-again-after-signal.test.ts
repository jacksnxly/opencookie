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
    afterLoss?: () => void;
    beforeCleanup?: () => Promise<void>;
    beforeCorrection?: () => Promise<void>;
    beforeRead?: (
      state: PersistedConsentState | null,
    ) => Promise<void> | undefined;
    beforeStage?: () => Promise<void>;
    failLastWrite?: () => Promise<void>;
    beforeSignal?: () => Promise<void>;
    down: boolean;
    loseStagedChoice: boolean;
    now: number;
  } = { down: true, loseStagedChoice: false, now: 1_000 };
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
        if (!candidate.pendingGrant) await ports.failLastWrite?.();
        if (ports.loseStagedChoice && !candidate.pendingGrant) {
          durable = null;
          ports.afterLoss?.();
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
      else await ports.beforeSignal?.();
    },
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String(++generated)}`,
    now: () => ports.now,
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

it("reports a failed signal to both presses when the save they wait for succeeds", async () => {
  const { page, permitted, ports, stored } = await site();
  await expect(page.acceptAll()).resolves.toMatchObject(unsaved);
  ports.down = false;
  const write = pause();
  ports.beforeStage = write.hold;
  let signals = 0;
  ports.beforeSignal = () => {
    signals += 1;
    return signals === 1
      ? Promise.reject(new Error("The signal is unavailable."))
      : Promise.resolve();
  };
  const first = page.retryPendingGrant();
  await write.entered;
  const second = page.retryPendingGrant();
  await turn();
  write.release();

  for (const result of await Promise.all([first, second])) {
    expect(result).toMatchObject({
      diagnostics: [{ code: "grant-signal-broadcast-failed" }],
      outcome: "pending",
    });
  }
  await turn();
  expect(signals).toBe(1);
  expect(stored()?.pendingGrant?.kind).toBe("decision");
  expect(permitted()).toEqual([]);

  // The next press is a new one: it sends the signal again.
  await expect(page.retryPendingGrant()).resolves.toMatchObject({
    outcome: "committed",
  });
  expect(signals).toBe(2);
  expect(permitted()).toEqual(PURPOSES);
});

it("tries once more when Retry is pressed before the page has shown that the save failed", async () => {
  const { calls, page, permitted, ports, stored } = await site();
  ports.down = false;
  ports.loseStagedChoice = true;
  const check = pause();
  ports.afterLoss = () => {
    ports.beforeRead = check.hold;
  };
  const running = page.acceptAll();
  await check.entered;
  expect(page.getSnapshot().pendingGrant?.phase).not.toBe("persistence");
  expect(permitted()).toEqual([]);
  const press = page.retryPendingGrant();
  await turn();
  delete ports.beforeRead;
  delete ports.afterLoss;
  ports.loseStagedChoice = false;
  check.release();

  await expect(running).resolves.toMatchObject({ outcome: "pending" });
  await expect(press).resolves.toMatchObject({ outcome: "committed" });
  expect(calls.overlapping).toBe(false);
  expect(stored()?.record?.method).toBe("accept-all");
  expect(permitted()).toEqual(PURPOSES);
});

it.each([
  ["Accept all", "acceptAll"],
  ["Retry", "retryPendingGrant"],
] as const)(
  "tries once more when %s is pressed while the last write is failing and the prepared choice stays stored",
  async (_name, press) => {
    const { calls, page, permitted, ports, stored } = await site();
    ports.down = false;
    const write = pause();
    ports.failLastWrite = async () => {
      await write.hold();
      delete ports.failLastWrite;
      throw new Error("The last write failed.");
    };
    const first = page.acceptAll();
    await write.entered;
    const second = page[press]();
    await turn();
    expect(permitted()).toEqual([]);
    write.release();

    await expect(first).resolves.toMatchObject({
      diagnostics: [{ code: "grant-activation-unconfirmed" }],
      outcome: "pending",
    });
    await expect(second).resolves.toMatchObject({ outcome: "committed" });
    expect(calls.overlapping).toBe(false);
    expect(stored()?.pendingGrant).toBeUndefined();
    expect(permitted()).toEqual(PURPOSES);
  },
);

it("does not write a choice again that expired before it could take effect", async () => {
  const { calls, page, permitted, ports } = await site();
  ports.down = false;
  const signal = pause();
  ports.beforeSignal = signal.hold;
  const first = page.acceptAll();
  await signal.entered;
  const second = page.acceptAll();
  await turn();
  ports.now += 2 * 86_400_000;
  signal.release();

  for (const result of await Promise.all([first, second])) {
    expect(result).toMatchObject({
      diagnostics: [{ code: "grant-expired-before-activation" }],
      outcome: "invalidated",
    });
  }
  expect(calls.stages).toBe(1);
  expect(permitted()).toEqual([]);
});
