import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  type ConsentRuntimeTransitionEffect,
  type DecisionStore,
  type OpenCookie,
  type PersistedConsentState,
  type PersistedDecisionRecord,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// A start announces the stored grant to the site's own ports. A choice made
// while a port has not answered waits for the start's read of the store, never
// for the port: a port that never answers must not keep a refusal unsaved.

type Port = "broadcast" | "reconcile";

const PURPOSES = ["analytics", "personalization"] as const;

const REFUSALS = {
  "reject all": {
    method: "reject-all",
    run: (client: OpenCookie) => client.rejectAll(),
  },
  "save nothing": {
    method: "granular",
    run: (client: OpenCookie) => client.savePreferences([]),
  },
  withdraw: {
    method: "withdrawal",
    run: (client: OpenCookie) => client.withdrawConsent(),
  },
} as const;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: PURPOSES.map((id) => ({ id })),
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
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "metrics",
      },
    ],
    services: [{ id: "metrics" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

type ActiveRecord = Exclude<
  PersistedDecisionRecord,
  { readonly method: "withdrawal" }
>;

function accepted(revision = 1): ActiveRecord {
  const { policySnapshot } = runtimePolicy();
  return {
    catalogueDigest: policySnapshot.catalogueDigest,
    decidedAt: revision * 1_000,
    decisionSurfaceDigest: policySnapshot.decisionSurfaceDigest,
    decisions: { analytics: "granted", personalization: "granted" },
    expiresAt: 86_400_000 + revision * 1_000,
    method: "accept-all",
    policyVersion: policySnapshot.policyVersion,
    recordId: "record-accepted",
    revision,
  };
}

const activeState = (): PersistedConsentState => ({ record: accepted() });

const stagedState = (): PersistedConsentState => ({
  pendingGrant: {
    candidate: accepted(),
    kind: "decision",
    receiptOccurredAt: 1_000,
    transitionId: "transition-staged",
  },
});

function memoryStore(initial: PersistedConsentState) {
  let durable: PersistedConsentState | null = initial;
  const equal = (expected: PersistedConsentState | null) =>
    durable === null || expected === null
      ? durable === expected
      : persistedConsentStatesEqual(durable, expected);
  let gate: Promise<void> | undefined;
  const store: DecisionStore = {
    clear: () => {
      durable = null;
      return Promise.resolve();
    },
    clearIfCurrent: (expected) => {
      if (!equal(expected)) return Promise.resolve("conflict" as const);
      durable = null;
      return Promise.resolve("cleared" as const);
    },
    compareAndSet: async (expected, candidate) => {
      if (gate) await gate;
      if (!equal(expected)) return { status: "conflict" as const };
      durable = candidate;
      return { status: "written" as const };
    },
    read: () =>
      Promise.resolve(
        durable === null
          ? { status: "missing" as const }
          : { state: durable, status: "stored" as const },
      ),
  };
  /** Holds every write until the returned function runs. */
  const holdWrites = () => {
    let open!: () => void;
    gate = new Promise((resolve) => {
      open = resolve;
    });
    return open;
  };
  return { holdWrites, store, stored: () => durable };
}

const permitted = (effect: ConsentRuntimeTransitionEffect) =>
  effect.runtime.permittedPurposeIds;

/** A page whose named port holds every effect that permits something. */
function page(memory: ReturnType<typeof memoryStore>, holds?: Port) {
  const calls: { port: Port; permits: readonly string[] }[] = [];
  let reached!: () => void;
  const held = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let answer!: () => void;
  let fail!: (error: Error) => void;
  const answered = new Promise<void>((resolve, reject) => {
    answer = resolve;
    fail = reject;
  });
  let clockFails = false;
  let generated = 0;
  const port = (name: Port) => (effect: ConsentRuntimeTransitionEffect) => {
    calls.push({ permits: permitted(effect), port: name });
    if (name !== holds || permitted(effect).length === 0) {
      return Promise.resolve();
    }
    reached();
    return answered;
  };
  const client = createOpenCookie({
    broadcast: port("broadcast"),
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String(++generated)}`,
    now: () => {
      if (clockFails) throw new Error("clock unavailable");
      return 3_000;
    },
    reconcile: port("reconcile"),
    ...runtimePolicy(),
    store: memory.store,
  });
  return {
    answer,
    breakClock: () => {
      clockFails = true;
    },
    calls,
    client,
    fail,
    fixClock: () => {
      clockFails = false;
    },
    held,
    permits: () => client.getSnapshot().runtime.permittedPurposeIds,
  };
}

async function settles<Result>(promise: Promise<Result>): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("The choice still waits for the start's port."));
        }, 500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const idle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function nextLoad(memory: ReturnType<typeof memoryStore>) {
  const next = page(memory);
  await settles(next.client.initialize());
  return next.permits();
}

describe("a choice made while the start announces the stored grant", () => {
  describe.each(["broadcast", "reconcile"] as const)(
    "with a %s that never answers",
    (port) => {
      it.each(Object.entries(REFUSALS))("stores %s", async (_name, refusal) => {
        const memory = memoryStore(activeState());
        const { calls, client, held, permits } = page(memory, port);
        void client.initialize();
        await settles(held);

        const result = await settles<{ readonly outcome: string }>(
          refusal.run(client),
        );

        expect(result.outcome).toBe("committed");
        expect(permits()).toEqual([]);
        expect(memory.stored()).not.toHaveProperty("pendingGrant");
        expect(memory.stored()?.record).toMatchObject({
          decisions: { analytics: "denied", personalization: "denied" },
          method: refusal.method,
        });
        for (const name of ["broadcast", "reconcile"] as const) {
          expect(calls.filter((call) => call.port === name).at(-1)).toEqual({
            permits: [],
            port: name,
          });
        }
        expect(await nextLoad(memory)).toEqual([]);
      });
    },
  );

  it.each(Object.entries(REFUSALS))(
    "stores %s over a grant the last page left staged",
    async (_name, refusal) => {
      const memory = memoryStore(stagedState());
      const { client, held, permits } = page(memory, "broadcast");
      void client.initialize();
      await settles(held);

      await settles<unknown>(refusal.run(client));

      expect(permits()).toEqual([]);
      expect(memory.stored()).not.toHaveProperty("pendingGrant");
      expect(memory.stored()?.record?.decisions).toEqual({
        analytics: "denied",
        personalization: "denied",
      });
      expect(await nextLoad(memory)).toEqual([]);
    },
  );

  it.each(
    (["broadcast", "reconcile"] as const).flatMap((slow) =>
      Object.entries(REFUSALS).map(
        ([name, refusal]) => [slow, name, refusal] as const,
      ),
    ),
  )(
    "leaves a %s that applies the old grant late on the refusal (%s)",
    async (slow, _name, refusal) => {
      const applied: Record<Port, readonly string[]> = {
        broadcast: [],
        reconcile: [],
      };
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      let generated = 0;
      const port =
        (name: Port) => async (effect: ConsentRuntimeTransitionEffect) => {
          if (name === slow && permitted(effect).length > 0) await answered;
          applied[name] = permitted(effect);
        };
      const client = createOpenCookie({
        broadcast: port("broadcast"),
        consentDurationMs: 86_400_000,
        idGenerator: (kind) => `${kind}-${String(++generated)}`,
        now: () => 3_000,
        reconcile: port("reconcile"),
        ...runtimePolicy(),
        store: memoryStore(activeState()).store,
      });
      void client.initialize();
      await idle();
      await settles<unknown>(refusal.run(client));

      answer();
      await idle();

      expect(applied).toEqual({ broadcast: [], reconcile: [] });
    },
  );

  it("stages a narrower save, so the next page load applies that and not the old grant", async () => {
    const memory = memoryStore(activeState());
    const { client, held, permits } = page(memory, "broadcast");
    void client.initialize();
    await settles(held);

    void client.savePreferences(["analytics"]);
    await idle();

    expect(permits()).toEqual([]);
    expect(memory.stored()?.pendingGrant).toMatchObject({
      candidate: {
        decisions: { analytics: "granted", personalization: "denied" },
      },
    });
    expect(await nextLoad(memory)).toEqual(["analytics"]);
  });

  it("stages a save made before the page has read the store", async () => {
    const memory = memoryStore(activeState());
    const { client, permits } = page(memory, "broadcast");

    void client.savePreferences(["analytics"]);
    await idle();

    expect(permits()).toEqual([]);
    expect(memory.stored()?.pendingGrant).toMatchObject({
      candidate: {
        decisions: { analytics: "granted", personalization: "denied" },
      },
    });
    expect(await nextLoad(memory)).toEqual(["analytics"]);
  });

  it.each(["answers", "fails"] as const)(
    "keeps the refusal when the port %s later",
    async (how) => {
      const memory = memoryStore(activeState());
      const { answer, calls, client, fail, held, permits } = page(
        memory,
        "broadcast",
      );
      const start = client.initialize();
      await settles(held);
      await settles(client.rejectAll());
      const heard = calls.length;

      if (how === "answers") answer();
      else fail(new Error("late failure"));
      const snapshot = await settles(start);
      await idle();

      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(client.getSnapshot().record?.method).toBe("reject-all");
      expect(permits()).toEqual([]);
      expect(memory.stored()).not.toHaveProperty("pendingGrant");
      expect(memory.stored()?.record?.method).toBe("reject-all");
      for (const call of calls.slice(heard)) expect(call.permits).toEqual([]);
    },
  );

  it("keeps the refusal when the start then ends on a failed clock", async () => {
    const memory = memoryStore(activeState());
    const { answer, breakClock, client, fixClock, held, permits } = page(
      memory,
      "broadcast",
    );
    const start = client.initialize();
    await settles(held);
    await settles(client.rejectAll());

    breakClock();
    answer();
    await settles(start.catch(() => undefined));
    fixClock();
    await settles(client.initialize().catch(() => undefined));
    await settles(client.refresh());

    expect(permits()).toEqual([]);
    expect(client.getSnapshot().record?.method).toBe("reject-all");
    expect(memory.stored()?.record?.method).toBe("reject-all");
  });

  it("does not start again from the old grant while the refusal is being written", async () => {
    const memory = memoryStore(activeState());
    const { answer, breakClock, calls, client, fixClock, held, permits } = page(
      memory,
      "broadcast",
    );
    const start = client.initialize();
    await settles(held);
    const openWrites = memory.holdWrites();
    const refusing = client.rejectAll();
    await idle();
    const heard = calls.length;

    breakClock();
    answer();
    await idle();
    fixClock();
    const again = client.initialize();
    await idle();
    openWrites();

    expect((await settles(refusing)).outcome).toBe("committed");
    await settles(start);
    await settles(again);
    expect(permits()).toEqual([]);
    expect(client.getSnapshot().record?.method).toBe("reject-all");
    expect(memory.stored()?.record?.method).toBe("reject-all");
    for (const call of calls.slice(heard)) expect(call.permits).toEqual([]);
  });

  it("reports a start that fails when no choice was made, and can start again", async () => {
    const memory = memoryStore(activeState());
    const { answer, breakClock, client, fixClock, held, permits } = page(
      memory,
      "broadcast",
    );
    const start = client.initialize();
    await settles(held);

    breakClock();
    answer();
    await expect(settles(start)).rejects.toThrow("clock unavailable");
    expect(permits()).toEqual([]);

    fixClock();
    await settles(client.initialize());
    expect(permits()).toEqual([...PURPOSES]);
  });

  it.each([
    ["accept all", accepted(), (client: OpenCookie) => client.acceptAll()],
    [
      "a save",
      {
        ...accepted(),
        decisions: { analytics: "granted", personalization: "denied" },
        method: "granular",
      } satisfies ActiveRecord,
      (client: OpenCookie) => client.savePreferences(["analytics"]),
    ],
  ] as const)(
    "joins the start when the visitor repeats %s the last page left staged",
    async (_name, candidate, repeat) => {
      const memory = memoryStore({
        pendingGrant: {
          candidate,
          kind: "decision",
          receiptOccurredAt: 1_000,
          transitionId: "transition-staged",
        },
      });
      const { answer, calls, client, held } = page(memory, "broadcast");
      void client.initialize();
      await settles(held);

      const repeating = repeat(client);
      await idle();
      expect(memory.stored()?.pendingGrant?.transitionId).toBe(
        "transition-staged",
      );
      answer();
      expect((await settles(repeating)).outcome).toBe("unchanged");

      expect(memory.stored()).toEqual({ record: candidate });
      expect(
        calls.filter(({ permits, port }) => port === "broadcast" && permits[0]),
      ).toHaveLength(1);
    },
  );

  it.each(["before", "after"] as const)(
    "retries the newer choice when asked %s it is staged",
    async (when) => {
      const memory = memoryStore(activeState());
      const { answer, client, held, permits } = page(memory, "broadcast");
      void client.initialize();
      await settles(held);

      const early = when === "before" ? client.retryPendingGrant() : undefined;
      const saving = client.savePreferences(["analytics"]);
      await idle();
      const retrying = client.retryPendingGrant();
      answer();

      expect((await settles(saving)).outcome).toBe("committed");
      expect((await settles(retrying)).outcome).toBe("committed");
      // Asked before the save, it reports the grant the save replaced.
      if (early) expect((await settles(early)).outcome).toBe("invalidated");
      expect(permits()).toEqual(["analytics"]);
    },
  );

  it("recovers when a repeated acceptance joined a start whose clock failed", async () => {
    const memory = memoryStore(activeState());
    const { answer, breakClock, client, fixClock, held, permits } = page(
      memory,
      "broadcast",
    );
    void client.initialize();
    await settles(held);
    const accepting = client.acceptAll();
    await idle();
    breakClock();
    answer();
    await expect(settles(accepting)).rejects.toThrow("clock unavailable");
    expect(permits()).toEqual([]);

    fixClock();
    await settles(client.acceptAll());
    expect(permits()).toEqual([...PURPOSES]);
    expect(memory.stored()).toEqual(activeState());
  });

  it("starts again after a save it rejects and a start that failed", async () => {
    const memory = memoryStore(activeState());
    const { answer, breakClock, client, fixClock, held, permits } = page(
      memory,
      "broadcast",
    );
    const start = client.initialize().catch(() => undefined);
    await settles(held);
    const saving = client
      .savePreferences(["unknown-purpose"])
      .catch(() => undefined);
    await idle();

    breakClock();
    answer();
    await settles(start);
    await settles(saving);
    await idle();
    expect(permits()).toEqual([]);

    fixClock();
    await settles(client.initialize());
    expect(permits()).toEqual([...PURPOSES]);
    expect(memory.stored()).toEqual(activeState());
  });

  it("joins the start when the visitor accepts what it is already announcing", async () => {
    const memory = memoryStore(activeState());
    const { answer, calls, client, held, permits } = page(memory, "broadcast");
    const start = client.initialize();
    await settles(held);

    const accepting = client.acceptAll();
    await idle();
    expect(permits()).toEqual([]);
    answer();
    await settles(accepting);
    await settles(start);

    expect(permits()).toEqual([...PURPOSES]);
    expect(
      calls.filter(({ permits, port }) => port === "broadcast" && permits[0]),
    ).toHaveLength(1);
    expect(memory.stored()).toEqual(activeState());
  });
});
