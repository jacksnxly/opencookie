import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";

// A choice reaches the store in two steps: it is staged, then activated once
// its broadcast has settled. A tab that reads the store in between finds no new
// decision yet. It answers "unchanged" and keeps what it has, unless what is
// stored already refuses something this tab still permits.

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

function tab(
  name: string,
  storage: Map<string, string>,
  policyVersion = "policy-1",
  extra: {
    readonly optOut?: readonly string[];
    readonly purposeIds?: readonly string[];
  } = {},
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
    ...(extra.optOut === undefined
      ? {}
      : {
          regionProfile: {
            optOutPurposeIds: extra.optOut,
            optOutRegions: ["US"],
            region: "US-CA",
          },
        }),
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

const KEY = "opencookie.consent";

async function opened(
  name: string,
  storage: Map<string, string>,
  purposeIds: readonly string[],
) {
  const page = tab(name, storage, "policy-1", { purposeIds });
  await page.client.initialize();
  await flush();
  return page;
}

describe("adopting while another tab's choice is only staged", () => {
  it("is unchanged for a tab with no decision, and adopts the choice once it is stored", async () => {
    const storage = new Map<string, string>();
    const deciding = await opened("deciding", storage, ["analytics"]);
    const other = await opened("other", storage, ["analytics"]);
    const writes = other.writes();
    const broadcast = gate();
    deciding.holds.broadcast = broadcast.held;
    const accepting = deciding.client.acceptAll();
    await flush();
    expect(storage.get(KEY)).toContain("pendingGrant");

    expect(await other.client.adoptStoredDecision()).toBe("unchanged");
    await flush();
    expect(other.client.getSnapshot().record).toBeUndefined();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(other.writes()).toBe(writes);

    broadcast.release();
    await accepting;
    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  });

  it("is unchanged for a tab whose decision the staged choice widens", async () => {
    const storage = new Map<string, string>();
    const ids = ["advertising", "analytics"];
    const deciding = await opened("deciding", storage, ids);
    await deciding.client.savePreferences(["analytics"]);
    const other = await opened("other", storage, ids);
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    const broadcast = gate();
    deciding.holds.broadcast = broadcast.held;
    const accepting = deciding.client.acceptAll();
    await flush();
    expect(storage.get(KEY)).toContain('"kind":"decision"');

    expect(await other.client.adoptStoredDecision()).toBe("unchanged");
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);

    broadcast.release();
    await accepting;
    expect(await other.client.adoptStoredDecision()).toBe("adopted");
    await flush();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual(ids);
  });

  it("is unchanged while a tab that loads restages the decision this tab has", async () => {
    const storage = new Map<string, string>();
    const other = await opened("other", storage, ["analytics"]);
    await other.client.acceptAll();
    const loading = tab("loading", storage);
    loading.holds.broadcast = new Promise<void>(() => undefined);
    void loading.client.initialize();
    await flush();
    expect(storage.get(KEY)).toContain('"kind":"restore"');

    expect(await other.client.adoptStoredDecision()).toBe("unchanged");
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  });

  it("is unavailable when the staged choice refuses something this tab permits", async () => {
    const storage = new Map<string, string>();
    const ids = ["advertising", "analytics"];
    const deciding = await opened("deciding", storage, ids);
    await deciding.client.acceptAll();
    const other = await opened("other", storage, ids);
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual(ids);
    deciding.holds.broadcast = new Promise<void>(() => undefined);
    void deciding.client.savePreferences(["analytics"]);
    await flush();
    expect(storage.get(KEY)).toContain('"kind":"decision"');

    expect(await other.client.adoptStoredDecision()).toBe("unavailable");
  });

  it("is unavailable when a refusal this tab has not heard of lies under the staged choice", async () => {
    const storage = new Map<string, string>();
    const deciding = await opened("deciding", storage, ["analytics"]);
    await deciding.client.acceptAll();
    const other = await opened("other", storage, ["analytics"]);
    await deciding.client.rejectAll();
    deciding.holds.broadcast = new Promise<void>(() => undefined);
    void deciding.client.acceptAll();
    await flush();
    expect(storage.get(KEY)).toContain('"kind":"decision"');

    expect(await other.client.adoptStoredDecision()).toBe("unavailable");
  });

  it("is unavailable when the staged choice was made under a policy this tab does not know", async () => {
    const storage = new Map<string, string>();
    const other = await opened("other", storage, ["analytics"]);
    await other.client.acceptAll();
    const newer = tab("newer", storage, "policy-2");
    await newer.client.initialize();
    await flush();
    newer.holds.broadcast = new Promise<void>(() => undefined);
    void newer.client.acceptAll();
    await flush();
    expect(storage.get(KEY)).toContain('"kind":"decision"');

    expect(await other.client.adoptStoredDecision()).toBe("unavailable");
  });

  it("is unavailable when the staged choice was made after this tab's decision ended", async () => {
    const storage = new Map<string, string>();
    const other = await opened("other", storage, ["analytics"]);
    await other.client.acceptAll();
    const later = await opened("later", storage, ["analytics"]);
    const at = 1_700_000_000_000 + 2 * 86_400_000;
    later.setClock(at);
    other.setClock(at);
    later.holds.broadcast = new Promise<void>(() => undefined);
    void later.client.acceptAll();
    await flush();
    expect(storage.get(KEY)).toContain('"kind":"decision"');

    expect(await other.client.adoptStoredDecision()).toBe("unavailable");
  });

  it("is unchanged for a tab whose own decision ended and was removed by another tab", async () => {
    const storage = new Map<string, string>();
    const other = await opened("other", storage, ["analytics"]);
    await other.client.acceptAll();
    const at = 1_700_000_000_000 + 2 * 86_400_000;
    other.setClock(at);
    storage.delete(KEY);
    await other.client.refresh();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    const deciding = tab("deciding", storage);
    deciding.setClock(at);
    await deciding.client.initialize();
    deciding.holds.broadcast = new Promise<void>(() => undefined);
    void deciding.client.acceptAll();
    await flush();
    expect(storage.get(KEY)).toContain('"kind":"decision"');

    expect(await other.client.adoptStoredDecision()).toBe("unchanged");
  });

  it("remembers the time it looked, so a clock set back cannot keep an ended decision", async () => {
    const storage = new Map<string, string>();
    const page = await opened("page", storage, ["analytics"]);
    await page.client.acceptAll();
    page.setClock(1_700_000_000_000 + 2 * 86_400_000);
    expect(await page.client.adoptStoredDecision()).toBe("unchanged");
    page.setClock(1_700_000_000_000 + 1);

    await page.client.refresh();
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  it("keeps a region's default running while a first choice that allows it is staged", async () => {
    const storage = new Map<string, string>();
    const extra = { optOut: ["analytics"], purposeIds: ["analytics"] };
    const other = tab("other", storage, "policy-1", extra);
    const deciding = tab("deciding", storage, "policy-1", extra);
    await other.client.initialize();
    await deciding.client.initialize();
    await flush();
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    deciding.holds.broadcast = new Promise<void>(() => undefined);
    void deciding.client.acceptAll();
    await flush();
    expect(storage.get(KEY)).toContain('"kind":"decision"');

    expect(await other.client.adoptStoredDecision()).toBe("unchanged");
    expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  });

  it("leaves a choice staged over an older copy of this tab's refusal to the tab that makes it", async () => {
    const storage = new Map<string, string>();
    const ids = ["advertising", "analytics"];
    const page = await opened("page", storage, ids);
    await page.client.savePreferences(["analytics"]);
    const deciding = await opened("deciding", storage, ids);
    deciding.holds.broadcast = new Promise<void>(() => undefined);
    const before = storage.get(KEY) ?? "";
    void deciding.client.acceptAll();
    await flush();
    const staged = storage.get(KEY) ?? "";
    expect(staged).toContain('"kind":"decision"');
    storage.set(KEY, before);
    await page.client.rejectAll();
    await flush();
    storage.set(KEY, staged);

    expect(await page.client.adoptStoredDecision()).toBe("unavailable");
    expect(storage.get(KEY)).toBe(staged);
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  it("is still unavailable for a stored decision of a policy this tab does not know, also when it already holds it", async () => {
    const storage = new Map<string, string>();
    const newer = tab("newer", storage, "policy-2");
    await newer.client.initialize();
    await newer.client.acceptAll();
    const older = await opened("older", storage, ["analytics"]);
    expect(older.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);

    expect(await older.client.adoptStoredDecision()).toBe("unavailable");
  });
});
