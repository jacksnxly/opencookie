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

function memoryStore(initial: PersistedConsentState | null) {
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
function page(
  memory: ReturnType<typeof memoryStore>,
  holds?: Port,
  restricted: readonly string[] = [],
) {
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
  let time = 3_000;
  const statuses: string[] = [];
  let generated = 0;
  const port = (name: Port) => (effect: ConsentRuntimeTransitionEffect) => {
    calls.push({ permits: permitted(effect), port: name });
    statuses.push(effect.persistenceStatus);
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
      return time;
    },
    privacyRestrictions: {
      purposeIds: restricted,
      resourceIds: [],
      serviceIds: [],
      source: "gpc",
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
    passExpiry: () => {
      time = 90_000_000;
    },
    permits: () => client.getSnapshot().runtime.permittedPurposeIds,
    statuses,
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
    "stores %s over a newer choice another tab saved before broadcast answered",
    async (_name, refusal) => {
      const memory = memoryStore(activeState());
      const { answer, calls, client, held, permits } = page(
        memory,
        "broadcast",
      );
      void client.initialize();
      await settles(held);
      await memory.store.compareAndSet(memory.stored(), {
        record: {
          ...accepted(2),
          decisions: { analytics: "granted", personalization: "denied" },
          method: "granular",
        },
      });

      await settles<unknown>(refusal.run(client));

      expect(permits()).toEqual([]);
      expect(memory.stored()).not.toHaveProperty("pendingGrant");
      expect(memory.stored()?.record?.decisions).toEqual({
        analytics: "denied",
        personalization: "denied",
      });

      answer();
      await idle();

      expect(permits()).toEqual([]);
      for (const name of ["broadcast", "reconcile"] as const) {
        expect(calls.filter((call) => call.port === name).at(-1)).toEqual({
          permits: [],
          port: name,
        });
      }
      expect(await nextLoad(memory)).toEqual([]);
    },
  );

  /** A page holding broadcast, whose store another tab then accepted again. */
  async function besideNewerAcceptance() {
    const memory = memoryStore(activeState());
    const opened = page(memory, "broadcast");
    void opened.client.initialize();
    await settles(opened.held);
    await memory.store.compareAndSet(memory.stored(), { record: accepted(2) });
    const published: string[] = [];
    opened.client.subscribe(() => published.push(...opened.permits()));
    return { ...opened, memory, published };
  }

  it("stages a narrower save over a newer choice another tab saved before broadcast answered", async () => {
    const { answer, client, memory, permits, published } =
      await besideNewerAcceptance();

    void client.savePreferences(["analytics"]);
    await idle();

    expect(permits()).toEqual([]);
    expect(memory.stored()?.pendingGrant).toMatchObject({
      candidate: {
        decisions: { analytics: "granted", personalization: "denied" },
      },
    });
    expect(await nextLoad(memory)).toEqual(["analytics"]);

    answer();
    await idle();
    expect(permits()).toEqual(["analytics"]);
    expect(published).not.toContain("personalization");
  });

  const narrowed: ActiveRecord = {
    ...accepted(2),
    decisions: { analytics: "granted", personalization: "denied" },
    method: "granular",
  };

  it.each<[string, PersistedConsentState]>([
    ["already saved", { record: narrowed }],
    [
      "already saved, with a wider one staged over it",
      {
        pendingGrant: {
          candidate: accepted(3),
          kind: "decision",
          receiptOccurredAt: 3_000,
          transitionId: "transition-other-tab",
        },
        record: narrowed,
      },
    ],
  ])(
    "applies a save another tab %s before broadcast answered",
    async (_name, other) => {
      const memory = memoryStore(activeState());
      const { answer, client, held, permits } = page(memory, "broadcast");
      void client.initialize();
      await settles(held);
      await memory.store.compareAndSet(memory.stored(), other);
      const published: string[] = [];
      client.subscribe(() => published.push(...permits()));

      const saved = client.savePreferences(["analytics"]);
      await idle();
      expect(memory.stored()?.record?.decisions).toEqual(narrowed.decisions);
      expect(memory.stored()?.pendingGrant).not.toHaveProperty("candidate");
      expect(await nextLoad(memory)).toEqual(["analytics"]);

      answer();
      await expect(settles(saved)).resolves.toMatchObject({
        effect: {
          events: [],
          persistenceStatus: "confirmed",
          record: { recordId: "record-accepted", revision: 2 },
        },
        outcome: "committed",
      });
      expect(memory.stored()).toEqual({ record: narrowed });
      expect(permits()).toEqual(["analytics"]);
      expect(published).not.toContain("personalization");
    },
  );

  it("leaves the page as it was when the client rejects a save made over another tab's newer choice", async () => {
    const { answer, client, memory, permits } = await besideNewerAcceptance();
    const before = client.getSnapshot();

    await expect(
      settles(client.savePreferences(["unknown-purpose"])),
    ).resolves.toMatchObject({ outcome: "rejected" });
    expect(client.getSnapshot()).toEqual(before);
    expect(memory.stored()).toEqual({ record: accepted(2) });

    // Nothing starts from the choice this page has not applied.
    answer();
    await idle();
    expect(permits()).toEqual([]);
    expect(memory.stored()).toEqual({ record: accepted(2) });
  });

  it("announces the start's grant once when Accept all follows a rejected save", async () => {
    const memory = memoryStore(activeState());
    const { answer, calls, client, held, permits } = page(memory, "broadcast");
    void client.initialize();
    await settles(held);

    await expect(
      settles(client.savePreferences(["unknown-purpose"])),
    ).resolves.toMatchObject({ outcome: "rejected" });
    const saved = client.acceptAll();
    await idle();
    expect(calls).toHaveLength(1);

    answer();
    await expect(settles(saved)).resolves.toMatchObject({
      outcome: "committed",
    });
    expect(calls.map(({ port }) => port)).toEqual(["broadcast", "reconcile"]);
    expect(memory.stored()).toEqual({ record: accepted() });
    expect(permits()).toEqual(["analytics", "personalization"]);
  });

  describe("a save the client rejects over another tab's newer choice", () => {
    const NEXT = {
      "accept all": (client: OpenCookie) => client.acceptAll(),
      "reject all": (client: OpenCookie) => client.rejectAll(),
      "save one purpose": (client: OpenCookie) =>
        client.savePreferences(["analytics"]),
    };
    const BROADCAST = ["answers later", "has answered", "has failed"] as const;

    /** What the visitor's next two choices do, with or without that save. */
    async function nextChoices(
      choose: (client: OpenCookie) => Promise<{ readonly outcome: string }>,
      broadcast: (typeof BROADCAST)[number],
      rejected: boolean,
    ) {
      const memory = memoryStore(activeState());
      const opened = page(memory, "broadcast");
      const { answer, client, fail, held, permits } = opened;
      const start = client.initialize().catch(() => undefined);
      await settles(held);
      if (broadcast === "has failed") {
        fail(new Error("broadcast unavailable"));
        await settles(start);
      }
      await memory.store.compareAndSet(memory.stored(), {
        record: accepted(2),
      });
      if (rejected) {
        await expect(
          settles(client.savePreferences(["unknown-purpose"])),
        ).resolves.toMatchObject({ outcome: "rejected" });
      }
      if (broadcast === "has answered") {
        answer();
        await idle();
      }
      const seen: unknown[] = [];
      while (seen.length < 2) {
        const saved = choose(client);
        await idle();
        answer();
        const { outcome } = await settles(saved);
        await idle();
        seen.push({
          decisions: memory.stored()?.record?.decisions,
          nextLoad: await nextLoad(memory),
          outcome,
          permits: permits(),
        });
      }
      return seen;
    }

    // Accept all before broadcast answers is the next test: without the
    // rejected save it joins the start's grant and needs a second try.
    it.each(
      BROADCAST.flatMap((broadcast) =>
        Object.entries(NEXT)
          .map(([name, choose]) => [broadcast, name, choose] as const)
          .filter(
            ([, name]) =>
              broadcast !== "answers later" || name !== "accept all",
          ),
      ),
    )(
      "changes nothing for the next choice when broadcast %s: %s",
      async (broadcast, _name, choose) => {
        expect(await nextChoices(choose, broadcast, true)).toEqual(
          await nextChoices(choose, broadcast, false),
        );
      },
    );

    it("lets Accept all apply once broadcast answers", async () => {
      const [first] = await nextChoices(
        NEXT["accept all"],
        "answers later",
        true,
      );
      expect(first).toMatchObject({
        nextLoad: ["analytics", "personalization"],
        permits: ["analytics", "personalization"],
      });
    });
  });

  it("applies a corrected save after a rejected one and another tab's wider choice", async () => {
    const memory = memoryStore({
      pendingGrant: {
        candidate: { ...narrowed, decidedAt: 1_000, revision: 1 },
        kind: "decision",
        receiptOccurredAt: 1_000,
        transitionId: "transition-staged",
      },
    });
    const { answer, client, held, permits } = page(memory, "broadcast");
    void client.initialize();
    await settles(held);
    await expect(
      settles(client.savePreferences(["unknown-purpose"])),
    ).resolves.toMatchObject({ outcome: "rejected" });
    await memory.store.compareAndSet(memory.stored(), { record: accepted(2) });

    const saved = client.savePreferences(["analytics"]);
    answer();
    await expect(settles(saved)).resolves.toMatchObject({
      outcome: "committed",
    });
    expect(permits()).toEqual(["analytics"]);
    expect(await nextLoad(memory)).toEqual(["analytics"]);
  });

  it("stores a refusal made inside broadcast after another tab saved a newer choice", async () => {
    const memory = memoryStore(activeState());
    const outcomes: string[] = [];
    let first = true;
    const client = createOpenCookie({
      broadcast: async (_effect, context) => {
        if (!first) return;
        first = false;
        await memory.store.compareAndSet(memory.stored(), {
          record: accepted(2),
        });
        const result = await context?.rejectAll();
        outcomes.push(result?.outcome ?? "none");
      },
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-inside`,
      now: () => 3_000,
      reconcile: () => Promise.resolve(),
      ...runtimePolicy(),
      store: memory.store,
    });
    await settles(client.initialize());
    await idle();

    expect(outcomes).toEqual(["committed"]);
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(memory.stored()?.record?.decisions).toEqual({
      analytics: "denied",
      personalization: "denied",
    });
  });

  it.each(Object.entries(REFUSALS))(
    "never publishes the grant again after %s, while reconcile has not answered",
    async (_name, refusal) => {
      const { answer, client, held, permits } = page(
        memoryStore(activeState()),
        "reconcile",
      );
      void client.initialize();
      await settles(held);
      const published: (readonly string[])[] = [];
      client.subscribe(() => published.push(permits()));

      await settles<unknown>(refusal.run(client));
      answer();
      await idle();

      expect(published.length).toBeGreaterThan(0);
      expect(published.flat()).toEqual([]);
    },
  );

  it.each(Object.entries(REFUSALS))(
    "lets the start finish the write it has begun before %s ends it",
    async (_name, refusal) => {
      const memory = memoryStore(activeState());
      const { answer, client, held } = page(memory, "broadcast");
      let ended = false;
      const start = client.initialize().then(() => {
        ended = true;
      });
      await settles(held);
      const write = memory.holdWrites();
      answer();
      await idle();

      const choice = refusal.run(client);
      await idle();
      expect(ended).toBe(false);

      write();
      await settles<unknown>(choice);
      await settles(start);
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    },
  );

  it("counts the grant as not activated until the client rejects the choice", async () => {
    const { client, held, permits } = page(
      memoryStore(activeState()),
      "reconcile",
    );
    const start = client.initialize();
    await settles(held);

    const save = client.savePreferences(["unknown-purpose"]);
    await settles(start);
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "pending",
      lastPersistenceStatus: "confirmed",
    });

    await expect(settles(save)).resolves.toMatchObject({ outcome: "rejected" });
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "active",
      lastPersistenceStatus: "confirmed",
    });
    expect(permits()).toEqual(["analytics", "personalization"]);
  });

  it.each(Object.entries(REFUSALS))(
    "publishes the grant as not activated in the same turn as %s",
    async (_name, refusal) => {
      const { answer, client, held } = page(
        memoryStore(activeState()),
        "reconcile",
      );
      void client.initialize();
      await settles(held);
      const seen: (string | undefined)[] = [];
      client.subscribe(() => seen.push(client.getSnapshot().grantActivation));

      const choice = refusal.run(client);
      client.openPreferences();

      expect(seen[0]).toBe("pending");
      await settles<unknown>(choice);
      answer();
      await idle();
      expect(seen.at(-1)).not.toBe("pending");
    },
  );

  it("reports an expired grant as saved and not activated after a rejected choice", async () => {
    const { answer, client, held, passExpiry, permits, statuses } = page(
      memoryStore(activeState()),
      "reconcile",
    );
    void client.initialize();
    await settles(held);

    passExpiry();
    statuses.length = 0;
    const refreshed = client.refresh();
    const save = client.savePreferences(["unknown-purpose"]);
    await expect(settles(save)).resolves.toMatchObject({ outcome: "rejected" });
    answer();
    await settles(refreshed);
    await idle();

    expect(permits()).toEqual([]);
    expect(client.getSnapshot()).toMatchObject({
      grantActivation: "not-applicable",
      lastPersistenceStatus: "confirmed",
    });
    expect(new Set(statuses)).toEqual(new Set(["confirmed"]));
  });

  it("keeps the grant activated on a loaded page while the client rejects a choice", async () => {
    const { client } = page(memoryStore(activeState()));
    await settles(client.initialize());

    const save = client.savePreferences(["unknown-purpose"]);
    const seen: (string | undefined)[] = [];
    for (let turn = 0; turn < 50; turn += 1) {
      seen.push(client.getSnapshot().grantActivation);
      await Promise.resolve();
    }
    await expect(settles(save)).resolves.toMatchObject({ outcome: "rejected" });

    expect(new Set(seen)).toEqual(new Set(["active"]));
  });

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

describe("a refusal whose own read finds what an unread start missed", () => {
  const refused = (): PersistedConsentState => ({
    record: {
      ...accepted(),
      decisions: { analytics: "denied", personalization: "denied" },
      method: "reject-all",
    },
  });
  const FOUND = {
    "a grant": activeState,
    "a staged grant": stagedState,
    "a refusal": refused,
    "a withdrawal": activeState,
    "an expired grant": activeState,
    "a grant Global Privacy Control restricts": activeState,
    nothing: () => null,
  };

  it.each(
    Object.keys(FOUND).flatMap((found) =>
      Object.keys(REFUSALS).map(
        (name) =>
          [found as keyof typeof FOUND, name as keyof typeof REFUSALS] as const,
      ),
    ),
  )(
    "shows a choice under way until it is stored or ends (%s, %s)",
    async (found, name) => {
      const memory = memoryStore(FOUND[found]());
      if (found === "a withdrawal") {
        const other = page(memory);
        await settles(other.client.initialize());
        await settles(other.client.withdrawConsent());
      }
      const { read } = memory.store;
      let reads = 0;
      const { client, passExpiry, permits } = page(
        {
          ...memory,
          store: {
            ...memory.store,
            read: () =>
              (reads += 1) === 1
                ? Promise.reject(new Error("offline"))
                : read(),
          },
        },
        undefined,
        found === "a grant Global Privacy Control restricts" ? PURPOSES : [],
      );
      await expect(settles(client.initialize())).rejects.toThrow();
      if (found === "an expired grant") passExpiry();
      const seen: (string | undefined)[] = [];
      client.subscribe(() => seen.push(client.getSnapshot().grantActivation));

      await settles<unknown>(REFUSALS[name].run(client));
      await idle();

      expect(seen[0]).toBe("pending");
      expect(seen.at(-1)).toBe("not-applicable");
      expect(client.getSnapshot().lastPersistenceStatus).not.toBe("pending");
      expect(permits()).toEqual([]);
    },
  );

  it.each(Object.keys(REFUSALS) as (keyof typeof REFUSALS)[])(
    "ends with the choice when the clock fails before it is stored (%s)",
    async (name) => {
      const memory = memoryStore(activeState());
      const { read } = memory.store;
      let reads = 0;
      const { breakClock, client, permits } = page({
        ...memory,
        store: {
          ...memory.store,
          read: () =>
            (reads += 1) === 1 ? Promise.reject(new Error("offline")) : read(),
        },
      });
      await expect(settles(client.initialize())).rejects.toThrow();
      breakClock();

      await expect(
        settles<unknown>(REFUSALS[name].run(client)),
      ).rejects.toThrow();
      await idle();

      expect(client.getSnapshot().grantActivation).toBe("not-applicable");
      expect(client.getSnapshot().lastPersistenceStatus).not.toBe("pending");
      expect(permits()).toEqual([]);
    },
  );
});
