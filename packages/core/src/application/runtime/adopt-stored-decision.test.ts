import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";

// Two tabs of one site share a decision store. When one tab decides, the other
// adopts the stored decision in place: no write, no second receipt, and the
// ports in the order a decision needs (Consent Mode before resources start; a
// narrowing blocks first). A record this tab cannot verify is not adopted.

// A port a test can hold, fail or release; no hold means it settles at once.
interface Holds {
  broadcast?: Promise<void>;
  failBroadcast?: boolean;
  failReconcile?: Error | undefined;
  reconcile?: Promise<void>;
}

function gate() {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

const flush = async () => {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

// Resolves with "hung" when the promise has not settled after a few turns.
const withinTurns = async <Value>(promise: Promise<Value>) => {
  const outcome = await Promise.race([
    promise,
    new Promise<"hung">((resolve) => {
      setTimeout(() => {
        resolve("hung");
      }, 100);
    }),
  ]);
  return outcome;
};

function tab(
  name: string,
  storage: Map<string, string>,
  policyVersion = "policy-1",
  extra: { readonly purposeIds?: readonly string[] } = {},
) {
  const calls: string[] = [];
  const effects: { port: string; permitted: readonly string[] }[] = [];
  const holds: Holds = {};
  let writes = 0;
  let clock = 1_700_000_000_000;
  const purposeIds = extra.purposeIds ?? ["analytics"];
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: purposeIds.map((id) => ({
      dataCategoryIds: ["usage-event"],
      disclosure: "Understand aggregate site usage.",
      id,
      label: id,
      operationIds: ["aggregate-measurement"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["session"],
    })),
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: purposeIds.map((id) => ({
      access: "optional" as const,
      id: `${id}-script`,
      purposeIds: [id],
      serviceId: "measurement-service",
    })),
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) {
    throw new Error("Test resource policy must be valid.");
  }
  let sequence = 0;
  const client = createOpenCookie({
    broadcast: (effect) => {
      calls.push("broadcast");
      effects.push({
        permitted: effect.runtime.permittedPurposeIds,
        port: "broadcast",
      });
      // A loop that never yields would call this forever; stop it at a cap.
      if (calls.filter((call) => call === "broadcast").length > 50) {
        return new Promise<void>(() => undefined);
      }
      if (holds.failBroadcast) return Promise.reject(new Error("broadcast"));
      return holds.broadcast ?? Promise.resolve();
    },
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => clock,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion,
    }),
    receipt: () => {
      calls.push("receipt");
      return Promise.resolve();
    },
    reconcile: (effect) => {
      calls.push("reconcile");
      effects.push({
        permitted: effect.runtime.permittedPurposeIds,
        port: "reconcile",
      });
      if (holds.failReconcile) return Promise.reject(holds.failReconcile);
      return holds.reconcile ?? Promise.resolve();
    },
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: createLocalStorageDecisionStore({
      key: "opencookie.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: {
        getItem: (key) => storage.get(key) ?? null,
        removeItem: (key) => {
          writes += 1;
          storage.delete(key);
        },
        setItem: (key, value) => {
          writes += 1;
          storage.set(key, value);
        },
      },
    }),
  });
  return {
    calls,
    client,
    effects,
    holds,
    setClock: (at: number) => {
      clock = at;
    },
    storage,
    writes: () => writes,
  };
}

describe("adopting a decision another tab stored", () => {
  it("adopts a grant in place: Consent Mode first, then resources; no write, no receipt", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    other.calls.length = 0;
    const writesBefore = other.writes();

    await deciding.client.acceptAll();
    const result = await other.client.adoptStoredDecision();

    expect(result).toBe("adopted");
    await flush();
    const adopted = other.client.getSnapshot();
    expect(adopted.record?.method).toBe("accept-all");
    expect(adopted.record?.recordId).toBe(
      deciding.client.getSnapshot().record?.recordId,
    );
    expect(adopted.runtime.permittedPurposeIds).toEqual(["analytics"]);
    expect(adopted.lastPersistenceStatus).toBe("confirmed");
    expect(other.calls).toEqual(["broadcast", "reconcile"]);
    expect(other.writes()).toBe(writesBefore);
  });

  it("adopts a narrowing in place: resources are blocked before Consent Mode hears it", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.acceptAll();
    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    other.calls.length = 0;

    await deciding.client.withdrawConsent();
    const result = await other.client.adoptStoredDecision();

    expect(result).toBe("adopted");
    await flush();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(other.calls).toEqual(["reconcile", "broadcast"]);
  });

  it("reports nothing to adopt when the stored decision is the one it has", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.acceptAll();
    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    other.calls.length = 0;

    expect(await other.client.adoptStoredDecision()).toBe("unchanged");
    expect(other.calls).toEqual([]);
  });

  it("does not adopt a record from a policy it does not know", async () => {
    const storage = new Map<string, string>();
    const newer = tab("newer", storage, "policy-2");
    const older = tab("older", storage, "policy-1");
    await newer.client.initialize();
    await older.client.initialize();
    older.calls.length = 0;

    await newer.client.acceptAll();
    const result = await older.client.adoptStoredDecision();

    expect(result).toBe("unavailable");
    expect(older.client.getSnapshot().record).toBeUndefined();
    expect(older.calls).toEqual([]);
  });

  it("adopts a grant without waiting for its ports", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    other.calls.length = 0;
    const writesBefore = other.writes();
    await deciding.client.acceptAll();
    const held = gate();
    other.holds.broadcast = held.held;

    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );
    await flush();

    const pending = other.client.getSnapshot();
    expect(pending.pendingGrant?.phase).toBe("broadcast");
    expect(pending.grantActivation).toBe("pending");
    expect(pending.runtime.permittedPurposeIds).toEqual([]);

    held.release();
    await flush();

    const adopted = other.client.getSnapshot();
    expect(adopted.runtime.permittedPurposeIds).toEqual(["analytics"]);
    expect(other.calls).toEqual(["broadcast", "reconcile"]);
    expect(other.writes()).toBe(writesBefore);
  });

  it("adopts a widening as a pending grant", async () => {
    const storage = new Map<string, string>();
    const options = { purposeIds: ["analytics", "marketing"] };
    const deciding = tab("deciding", storage, "policy-1", options);
    const other = tab("other", storage, "policy-1", options);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.savePreferences(["analytics"]);
    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    other.calls.length = 0;
    const writesBefore = other.writes();
    await deciding.client.savePreferences(["analytics", "marketing"]);
    const held = gate();
    other.holds.broadcast = held.held;

    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );
    await flush();

    const pending = other.client.getSnapshot();
    expect(pending.pendingGrant?.phase).toBe("broadcast");
    expect(pending.grantActivation).toBe("pending");
    expect(pending.runtime.permittedPurposeIds).toEqual([]);

    held.release();
    await flush();

    expect(
      [...other.client.getSnapshot().runtime.permittedPurposeIds].sort(),
    ).toEqual(["analytics", "marketing"]);
    expect(other.writes()).toBe(writesBefore);
  });

  it("adopts a narrowing without waiting for its ports", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.acceptAll();
    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    other.calls.length = 0;
    const writesBefore = other.writes();
    await deciding.client.withdrawConsent();
    const held = gate();
    other.holds.reconcile = held.held;

    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);

    held.release();
    await flush();

    expect(other.calls).toEqual(["reconcile", "broadcast"]);
    expect(other.writes()).toBe(writesBefore);
  });

  it("writes nothing when the adopted grant's broadcast fails", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    other.calls.length = 0;
    await deciding.client.acceptAll();
    const bytes = storage.get("opencookie.consent");
    const writesBefore = other.writes();
    other.holds.failBroadcast = true;

    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );
    await flush();

    const failed = other.client.getSnapshot();
    expect(failed.pendingGrant).toBeDefined();
    expect(failed.runtime.permittedPurposeIds).toEqual([]);
    expect(storage.get("opencookie.consent")).toBe(bytes);
    expect(other.writes()).toBe(writesBefore);
    expect(other.calls).not.toContain("receipt");

    other.holds.failBroadcast = false;
    await other.client.refresh();
    await flush();
    // refresh does not retry a pending grant; retryPendingGrant does.
    expect(other.client.getSnapshot().pendingGrant).toBeDefined();
    await other.client.retryPendingGrant();
    await flush();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(storage.get("opencookie.consent")).toBe(bytes);
    expect(other.writes()).toBe(writesBefore);
    expect(other.calls).not.toContain("receipt");
  });

  it("writes nothing when an adopted grant expires before it activates", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    other.calls.length = 0;
    await deciding.client.acceptAll();
    const bytes = storage.get("opencookie.consent");
    const writesBefore = other.writes();
    const held = gate();
    other.holds.broadcast = held.held;

    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );
    other.setClock(1_700_000_000_000 + 86_400_001);
    held.release();
    await flush();

    expect(other.writes()).toBe(writesBefore);
    expect(storage.get("opencookie.consent")).toBe(bytes);
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(other.calls).not.toContain("receipt");
  });

  it("lets a decision stored during a pending adoption win", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    other.calls.length = 0;
    await deciding.client.acceptAll();
    const writesBefore = other.writes();
    const held = gate();
    other.holds.broadcast = held.held;
    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );

    await deciding.client.rejectAll();
    const refusal = storage.get("opencookie.consent");
    held.release();
    await flush();

    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(other.writes()).toBe(writesBefore);
    expect(storage.get("opencookie.consent")).toBe(refusal);
    expect(refusal).toContain("reject-all");
  });

  // What a page shows of its decision: the same for a tab that adopted it and
  // a tab that read it fresh.
  const view = (client: ReturnType<typeof tab>["client"]) => {
    const snapshot = client.getSnapshot();
    return {
      lastPersistenceStatus: snapshot.lastPersistenceStatus,
      method: snapshot.record?.method,
      pendingGrant: snapshot.pendingGrant,
      permitted: snapshot.runtime.permittedPurposeIds,
      preferencesOpen: snapshot.preferencesOpen,
      prompt:
        snapshot.runtime.policyReconciliation?.prompt ??
        snapshot.runtime.consentEvaluation.prompt,
      recordId: snapshot.record?.recordId,
    };
  };

  it("adopts a decision stored while an adopted grant was pending", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.acceptAll();
    const writesBefore = other.writes();
    const held = gate();
    other.holds.broadcast = held.held;
    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );

    await deciding.client.rejectAll();
    held.release();
    await flush();

    const fresh = tab("fresh", storage);
    await fresh.client.initialize();
    expect(view(other.client)).toEqual(view(fresh.client));
    expect(other.client.getSnapshot().pendingGrant).toBeUndefined();
    expect(other.client.getSnapshot().record?.method).toBe("reject-all");
    expect(other.writes()).toBe(writesBefore);
  });

  it("settles an adopted grant that expired before it activated as a fresh read does", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.acceptAll();
    const bytes = storage.get("opencookie.consent");
    const writesBefore = other.writes();
    const held = gate();
    other.holds.broadcast = held.held;
    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );
    const late = 1_700_000_000_000 + 86_400_001;
    other.setClock(late);
    held.release();
    await flush();

    const fresh = tab("fresh", storage);
    fresh.setClock(late);
    await fresh.client.initialize();
    expect(view(other.client)).toEqual(view(fresh.client));
    expect(other.client.getSnapshot().pendingGrant).toBeUndefined();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(other.writes()).toBe(writesBefore);
    expect(storage.get("opencookie.consent")).toBe(bytes);
  });

  it("retries a narrowing adoption's failed cleanup on refresh", async () => {
    const storage = new Map<string, string>();
    const deciding = tab("deciding", storage);
    const other = tab("other", storage);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.acceptAll();
    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    await deciding.client.rejectAll();
    other.calls.length = 0;
    const failure = new Error("reconcile failed");
    other.holds.failReconcile = failure;

    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(other.calls).toEqual(["reconcile", "broadcast"]);

    other.calls.length = 0;
    await expect(other.client.refresh()).rejects.toBe(failure);
    expect(other.calls).toEqual(["reconcile"]);

    other.holds.failReconcile = undefined;
    other.calls.length = 0;
    await expect(other.client.refresh()).resolves.toBeDefined();
    expect(other.calls).toEqual(["reconcile"]);
  });

  it("applies expiry on refresh after an adopted narrowing whose broadcast never settles", async () => {
    const storage = new Map<string, string>();
    const options = { purposeIds: ["analytics", "ads"] };
    const deciding = tab("deciding", storage, "policy-1", options);
    const other = tab("other", storage, "policy-1", options);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.acceptAll();
    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    await deciding.client.savePreferences(["analytics"]);
    other.holds.broadcast = new Promise<void>(() => undefined);
    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );
    await flush();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);

    other.setClock(1_700_000_000_000 + 2 * 86_400_000);
    void other.client.refresh().catch(() => undefined);
    await flush();

    const expired = other.client.getSnapshot();
    expect(expired.runtime.consentEvaluation.status).toBe("expired");
    expect(expired.runtime.permittedPurposeIds).toEqual([]);
  });

  it("keeps what the tab permitted when an adopted widening's activation conflicts", async () => {
    const storage = new Map<string, string>();
    const options = { purposeIds: ["analytics", "marketing"] };
    const deciding = tab("deciding", storage, "policy-1", options);
    const other = tab("other", storage, "policy-1", options);
    const third = tab("third", storage, "policy-1", options);
    await deciding.client.initialize();
    await other.client.initialize();
    await deciding.client.savePreferences(["analytics"]);
    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    await deciding.client.savePreferences(["analytics", "marketing"]);
    const held = gate();
    other.holds.broadcast = held.held;
    expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
      "adopted",
    );
    // A third tab loads meanwhile and stages the stored grant as a restore.
    third.holds.broadcast = new Promise<void>(() => undefined);
    void third.client.initialize();
    await flush();
    expect(storage.get("opencookie.consent")).toContain("pendingGrant");
    // The adopted grant's own broadcast is the first one; what follows is its
    // correction after the conflict.
    const announced = other.effects.length;

    held.release();
    await flush();

    const corrections = other.effects.slice(announced);
    expect(corrections.length).toBeGreaterThan(0);
    for (const { permitted } of corrections) {
      expect(permitted).toEqual(["analytics"]);
    }
    // Another tab's staged state keeps the grant pending, as for any conflict.
    expect(other.client.getSnapshot().pendingGrant).toBeDefined();
  });

  describe("an adoption that opens one purpose and revokes another", () => {
    const widthOf = (
      effects: readonly { port: string; permitted: readonly string[] }[],
      port: string,
      permitted: readonly string[],
    ) =>
      effects.findIndex(
        (entry) =>
          entry.port === port &&
          entry.permitted.length === permitted.length &&
          permitted.every((purposeId) => entry.permitted.includes(purposeId)),
      );

    it("narrows at once while the grant's broadcast is held, and opens after it", async () => {
      const storage = new Map<string, string>();
      const options = { purposeIds: ["analytics", "marketing"] };
      const deciding = tab("deciding", storage, "policy-1", options);
      const other = tab("other", storage, "policy-1", options);
      await deciding.client.initialize();
      await other.client.initialize();
      await deciding.client.savePreferences(["analytics"]);
      expect(await other.client.adoptStoredDecision()).toBe("adopted");
      await flush();
      await deciding.client.savePreferences(["marketing"]);
      const held = gate();
      other.holds.broadcast = held.held;
      const mark = other.effects.length;

      expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
        "adopted",
      );
      await flush();

      const heard = other.effects.slice(mark);
      expect(widthOf(heard, "reconcile", [])).toBeGreaterThanOrEqual(0);
      expect(widthOf(heard, "broadcast", [])).toBeGreaterThanOrEqual(0);
      expect(widthOf(heard, "broadcast", ["marketing"])).toBe(-1);
      expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
      expect(other.client.getSnapshot().pendingGrant?.phase).toBe("broadcast");

      held.release();
      await flush();
      // The denied broadcast went out before the grant's own.
      const all = other.effects.slice(mark);
      expect(widthOf(all, "broadcast", ["marketing"])).toBeGreaterThan(
        widthOf(all, "broadcast", []),
      );
      expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
        "marketing",
      ]);
    });

    it("keeps what both decisions permit while it narrows", async () => {
      const storage = new Map<string, string>();
      const options = { purposeIds: ["analytics", "ads", "marketing"] };
      const deciding = tab("deciding", storage, "policy-1", options);
      const other = tab("other", storage, "policy-1", options);
      await deciding.client.initialize();
      await other.client.initialize();
      await deciding.client.savePreferences(["analytics", "ads"]);
      expect(await other.client.adoptStoredDecision()).toBe("adopted");
      await flush();
      await deciding.client.savePreferences(["analytics", "marketing"]);
      const held = gate();
      other.holds.broadcast = held.held;
      const mark = other.effects.length;

      expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
        "adopted",
      );
      await flush();

      const heard = other.effects.slice(mark);
      expect(widthOf(heard, "reconcile", ["analytics"])).toBeGreaterThanOrEqual(
        0,
      );
      for (const entry of heard.slice(
        0,
        widthOf(heard, "broadcast", ["analytics", "marketing"]),
      )) {
        expect(entry.permitted).not.toContain("ads");
        expect(entry.permitted).not.toContain("marketing");
      }
    });

    it("narrows when the settle adopts a stored state that revokes what the tab permits", async () => {
      const storage = new Map<string, string>();
      const options = { purposeIds: ["analytics", "marketing"] };
      const deciding = tab("deciding", storage, "policy-1", options);
      const other = tab("other", storage, "policy-1", options);
      await deciding.client.initialize();
      await other.client.initialize();
      await deciding.client.savePreferences(["analytics"]);
      expect(await other.client.adoptStoredDecision()).toBe("adopted");
      await flush();
      await deciding.client.savePreferences(["analytics", "marketing"]);
      const held = gate();
      other.holds.broadcast = held.held;
      expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
        "adopted",
      );
      await deciding.client.savePreferences(["marketing"]);
      const mark = other.effects.length;

      held.release();
      delete other.holds.broadcast;
      await flush();

      const heard = other.effects.slice(mark);
      expect(widthOf(heard, "reconcile", [])).toBeGreaterThanOrEqual(0);
      expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
        "marketing",
      ]);
    });
  });

  describe("a refusal made while an adopted grant's narrowing waits", () => {
    const three = { purposeIds: ["analytics", "ads", "marketing"] };
    // The narrowing waits on lane 1 behind a held port; the visitor then
    // decides in this tab, and the narrowing's ports must not follow.
    async function waiting(hold: "broadcast" | "reconcile") {
      const storage = new Map<string, string>();
      const deciding = tab("deciding", storage, "policy-1", three);
      const other = tab("other", storage, "policy-1", three);
      await deciding.client.initialize();
      await other.client.initialize();
      await deciding.client.savePreferences(["analytics", "ads"]);
      expect(await other.client.adoptStoredDecision()).toBe("adopted");
      await flush();
      await deciding.client.savePreferences(["analytics", "marketing"]);
      const held = gate();
      if (hold === "broadcast") {
        // An earlier adoption's slow broadcast keeps lane 1 busy.
        await deciding.client.savePreferences(["analytics", "ads"]);
        other.holds.broadcast = held.held;
        expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
          "adopted",
        );
        await flush();
        await deciding.client.savePreferences(["analytics", "marketing"]);
      } else {
        other.holds.reconcile = held.held;
      }
      expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
        "adopted",
      );
      await flush();
      return { held, other };
    }

    it.each([
      ["rejecting", "broadcast", "rejectAll"],
      ["withdrawing", "broadcast", "withdrawConsent"],
      ["rejecting", "reconcile", "rejectAll"],
    ] as const)(
      "stops the narrowing's ports after %s, held on its %s",
      async (_name, hold, decide) => {
        const { held, other } = await waiting(hold);
        const mark = other.effects.length;

        void other.client[decide]().catch(() => undefined);
        await flush();
        held.release();
        await flush();
        await flush();

        const heard = other.effects.slice(mark);
        for (const entry of heard) expect(entry.permitted).toEqual([]);
        expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
          [],
        );
      },
    );
  });

  describe("another tab's commit in progress", () => {
    const two = { purposeIds: ["analytics", "ads"] };
    const key = "opencookie.consent";
    // The deciding tab has stored analytics, this tab adopted it with its
    // broadcast held, and the deciding tab then starts to accept all with a
    // broadcast that never settles: the store holds its staged state.
    async function staged() {
      const storage = new Map<string, string>();
      const deciding = tab("deciding", storage, "policy-1", two);
      const other = tab("other", storage, "policy-1", two);
      await deciding.client.initialize();
      await other.client.initialize();
      await deciding.client.savePreferences(["analytics"]);
      const held = gate();
      other.holds.broadcast = held.held;
      expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
        "adopted",
      );
      const commit = gate();
      deciding.holds.broadcast = commit.held;
      void deciding.client.acceptAll();
      await flush();
      expect(storage.get(key)).toContain("pendingGrant");
      return { commit, deciding, held, other, storage };
    }

    it("leaves an adopted grant pending when the store holds another tab's staged state", async () => {
      const { held, other, storage } = await staged();
      const bytes = storage.get(key);
      const writesBefore = other.writes();

      held.release();
      await flush();
      let ticked = false;
      setTimeout(() => {
        ticked = true;
      }, 0);
      await new Promise((resolve) => setTimeout(resolve, 5));

      expect(ticked).toBe(true);
      // The adopted grant's own broadcast, then the corrective one that tells
      // the host nothing is permitted.
      expect(other.calls.filter((call) => call === "broadcast")).toHaveLength(
        2,
      );
      const snapshot = other.client.getSnapshot();
      expect(snapshot.pendingGrant?.phase).toBe("broadcast");
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      expect(other.writes()).toBe(writesBefore);
      expect(storage.get(key)).toBe(bytes);
    });

    it("settles to what the store holds once the other tab's commit has finished", async () => {
      const { commit, deciding, held, other, storage } = await staged();
      const writesBefore = other.writes();
      held.release();
      await flush();
      commit.release();
      await flush();
      expect(storage.get(key)).not.toContain("pendingGrant");

      await other.client.adoptStoredDecision();
      await flush();

      const fresh = tab("fresh", storage, "policy-1", two);
      await fresh.client.initialize();
      expect(other.client.getSnapshot().pendingGrant).toBeUndefined();
      expect(other.client.getSnapshot().record?.recordId).toBe(
        deciding.client.getSnapshot().record?.recordId,
      );
      expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        fresh.client.getSnapshot().runtime.permittedPurposeIds,
      );
      expect(other.writes()).toBe(writesBefore);
    });

    it("settles a stuck adopted grant on refresh once the other tab's commit has finished", async () => {
      const { commit, deciding, held, other, storage } = await staged();
      const writesBefore = other.writes();
      held.release();
      await flush();
      commit.release();
      await flush();
      expect(storage.get(key)).not.toContain("pendingGrant");
      expect(other.client.getSnapshot().pendingGrant?.phase).toBe("broadcast");

      void other.client.refresh().catch(() => undefined);
      await flush();

      const fresh = tab("fresh", storage, "policy-1", two);
      await fresh.client.initialize();
      expect(other.client.getSnapshot().pendingGrant).toBeUndefined();
      expect(other.client.getSnapshot().record?.recordId).toBe(
        deciding.client.getSnapshot().record?.recordId,
      );
      expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        fresh.client.getSnapshot().runtime.permittedPurposeIds,
      );
      expect(other.writes()).toBe(writesBefore);
    });

    it("leaves an adopted grant whose broadcast is in flight alone on refresh", async () => {
      const storage = new Map<string, string>();
      const deciding = tab("deciding", storage, "policy-1", two);
      const other = tab("other", storage, "policy-1", two);
      await deciding.client.initialize();
      await other.client.initialize();
      await deciding.client.savePreferences(["analytics"]);
      const held = gate();
      other.holds.broadcast = held.held;
      expect(await withinTurns(other.client.adoptStoredDecision())).toBe(
        "adopted",
      );
      await flush();
      const before = other.calls.length;

      void other.client.refresh().catch(() => undefined);
      await flush();

      expect(other.calls).toHaveLength(before);
      expect(other.client.getSnapshot().pendingGrant?.phase).toBe("broadcast");
      held.release();
      await flush();
      expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
        "analytics",
      ]);
    });
  });
});
