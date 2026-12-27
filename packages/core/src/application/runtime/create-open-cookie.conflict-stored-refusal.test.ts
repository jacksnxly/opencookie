import { describe, expect, it } from "vitest";

import {
  type ConsentRuntimeDecisionResult,
  createOpenCookie,
  type DecisionStore,
  type DecisionStoreReadResult,
  type OpenCookieOptions,
  type OpenCookiePendingGrantRetryResult,
  type PersistedConsentState,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import {
  decisionStoreClearPrecondition,
  decisionStorePreconditionFailure,
} from "../persistence/persist-grant.js";

// When another tab's write changes the store first, this tab's choice is not
// written, and the tab keeps only what the stored decision still grants. Only
// the committed decision counts: another tab's pending grant grants nothing
// until it is confirmed, and an expired decision grants nothing at all.

const DAY_MS = 86_400_000;
const clock = { now: 1_700_000_000_000 };

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [
        { id: "advertising" },
        { id: "analytics" },
        { id: "personalization" },
      ],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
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
      {
        access: "optional",
        id: "personalization-script",
        purposeIds: ["personalization"],
        serviceId: "recommendations",
      },
    ],
    services: [{ id: "ads" }, { id: "metrics" }, { id: "recommendations" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return {
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: catalogue.policy,
      policyVersion: "policy-1",
    }),
    resourcePolicy: resources.resourcePolicy,
  };
}

/**
 * One decision store that every tab shares, with the built-in stores'
 * preconditions. Another page can empty it, and another tab's write can land
 * just before the next compare-and-set.
 */
function sharedStore() {
  let durable: PersistedConsentState | null = null;
  let landing: PersistedConsentState | undefined;
  const current = (): DecisionStoreReadResult =>
    durable === null
      ? { status: "missing" }
      : { state: durable, status: "stored" };
  const store: DecisionStore = {
    clear: () => {
      durable = null;
      return Promise.resolve();
    },
    clearIfCurrent: (expected) => {
      const failure = decisionStoreClearPrecondition(current(), expected);
      if (failure !== undefined) return Promise.resolve(failure);
      durable = null;
      return Promise.resolve("cleared" as const);
    },
    compareAndSet: (expected, candidate) => {
      if (landing !== undefined) {
        durable = landing;
        landing = undefined;
      }
      const failure = decisionStorePreconditionFailure(current(), expected);
      if (failure !== undefined) return Promise.resolve({ status: failure });
      durable = candidate;
      return Promise.resolve({ status: "written" as const });
    },
    read: () => Promise.resolve(current()),
  };
  return {
    empty: () => {
      durable = null;
    },
    landBeforeNextWrite: (state: PersistedConsentState) => {
      landing = state;
    },
    store,
    stored: () => durable,
  };
}

function tab(
  name: string,
  store: DecisionStore,
  ports: Pick<OpenCookieOptions, "broadcast" | "regionProfile"> = {},
  consentDurationMs = DAY_MS,
) {
  let sequence = 0;
  return createOpenCookie({
    ...runtimePolicy(),
    ...ports,
    consentDurationMs,
    idGenerator: (kind) => `${name}-${kind}-${String((sequence += 1))}`,
    now: () => (clock.now += 1),
    store,
  });
}

type Tab = ReturnType<typeof tab>;

const permitted = (client: Tab) =>
  client.getSnapshot().runtime.permittedPurposeIds;

const outcomeOf = (
  result: ConsentRuntimeDecisionResult | OpenCookiePendingGrantRetryResult,
) => ({
  codes:
    "diagnostics" in result
      ? (result.diagnostics ?? []).map(({ code }) => code)
      : [],
  outcome: result.outcome,
});

const COMMITTED = { codes: [], outcome: "committed" };
const NOT_WRITTEN = { codes: ["grant-write-conflict"], outcome: "pending" };

/** Lets every store call and port the tabs started settle. */
const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });

/** Every list of purposes the tab permits from now on, as it publishes it. */
function watch(client: Tab) {
  const seen: (readonly string[])[] = [];
  client.subscribe(() => {
    seen.push(permitted(client));
  });
  return seen;
}

/** Tab A permits analytics from its own stored choice. */
async function tabPermittingAnalytics(memory: ReturnType<typeof sharedStore>) {
  const a = tab("a", memory.store);
  await a.initialize();
  expect(outcomeOf(await a.savePreferences(["analytics"]))).toEqual(COMMITTED);
  await settle();
  expect(permitted(a)).toEqual(["analytics"]);
  return a;
}

/**
 * Tab A keeps analytics after its Accept all lost to tab B's Accept all, and
 * its store's reads answer `unreadable` once that is set.
 */
async function beatenTabWithFailingReads(
  unreadable: () => Promise<DecisionStoreReadResult>,
) {
  const memory = sharedStore();
  let failing = false;
  const a = tab("a", {
    ...memory.store,
    read: () => (failing ? unreadable() : memory.store.read()),
  });
  await a.initialize();
  expect(outcomeOf(await a.savePreferences(["analytics"]))).toEqual(COMMITTED);
  await settle();
  const b = tab("b", memory.store);
  await b.initialize();
  expect(outcomeOf(await b.acceptAll())).toEqual(COMMITTED);
  await settle();
  expect(outcomeOf(await a.acceptAll())).toEqual(NOT_WRITTEN);
  await settle();
  expect(permitted(a)).toEqual(["analytics"]);
  failing = true;
  return a;
}

describe("a choice whose write another tab's write beat", () => {
  it("keeps nothing when the stored decision refuses, though another tab's Accept all waits in the store", async () => {
    const memory = sharedStore();
    const a = await tabPermittingAnalytics(memory);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = false;
    const b = tab("b", memory.store, {
      broadcast: () => (holding ? held : Promise.resolve()),
    });
    await b.initialize();
    await settle();
    expect(outcomeOf(await b.rejectAll())).toEqual(COMMITTED);
    await settle();
    holding = true;
    const other = b.acceptAll();
    await settle();
    // The premise: the store's decision refuses, and tab B's Accept all waits
    // in it as a pending grant, held in its broadcast.
    const inFlight = memory.stored();
    expect(inFlight?.record?.method).toBe("reject-all");
    expect(inFlight?.pendingGrant).toBeDefined();
    expect(permitted(a)).toEqual(["analytics"]);
    const published = watch(a);

    const result = await a.acceptAll();
    await settle();

    expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual([]);
    expect(published.some((purposes) => purposes.includes("analytics"))).toBe(
      false,
    );
    expect(memory.stored()).toEqual(inFlight);

    release();
    expect(outcomeOf(await other)).toEqual(COMMITTED);
  });

  it("stops what another tab's narrowing refuses while that narrowing waits in the store", async () => {
    const memory = sharedStore();
    const a = tab("a", memory.store);
    await a.initialize();
    expect(
      outcomeOf(await a.savePreferences(["advertising", "analytics"])),
    ).toEqual(COMMITTED);
    await settle();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holding = false;
    const b = tab("b", memory.store, {
      broadcast: () => (holding ? held : Promise.resolve()),
    });
    await b.initialize();
    await settle();
    expect(permitted(b)).toEqual(["advertising", "analytics"]);
    holding = true;
    const other = b.savePreferences(["analytics"]);
    await settle();
    // The premise: the stored decision still grants advertising, and tab B's
    // choice that refuses it waits in the store as a pending grant.
    const inFlight = memory.stored();
    expect(inFlight?.record?.decisions["advertising"]).toBe("granted");
    expect(inFlight?.pendingGrant?.kind).toBe("decision");
    expect(permitted(a)).toEqual(["advertising", "analytics"]);
    const published = watch(a);

    const result = await a.acceptAll();
    await settle();

    expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual(["analytics"]);
    expect(published.some((purposes) => purposes.includes("advertising"))).toBe(
      false,
    );
    expect(memory.stored()).toEqual(inFlight);

    release();
    expect(outcomeOf(await other)).toEqual(COMMITTED);
    await settle();
    expect(permitted(a)).toEqual(["analytics"]);
  });

  it("keeps nothing when the tab had no decision of its own", async () => {
    const memory = sharedStore();
    const a = tab("a", memory.store);
    await a.initialize();
    expect(permitted(a)).toEqual([]);
    const b = tab("b", memory.store);
    await b.initialize();
    expect(outcomeOf(await b.acceptAll())).toEqual(COMMITTED);
    await settle();
    const stored = memory.stored();
    const published = watch(a);

    const result = await a.acceptAll();
    await settle();

    expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual([]);
    expect(published.every((purposes) => purposes.length === 0)).toBe(true);
    expect(memory.stored()).toEqual(stored);
  });

  it("keeps nothing when the stored decision has expired", async () => {
    const memory = sharedStore();
    const a = await tabPermittingAnalytics(memory);
    // Tab B's page asks again after 10 ms, so its decision expires first.
    const b = tab("b", memory.store, {}, 10);
    await b.initialize();
    await settle();
    expect(outcomeOf(await b.acceptAll())).toEqual(COMMITTED);
    await settle();
    const stored = memory.stored();
    clock.now += 60_000;
    expect(stored?.record?.expiresAt).toBeLessThan(clock.now);
    const published = watch(a);

    const result = await a.acceptAll();
    await settle();

    expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual([]);
    expect(published.some((purposes) => purposes.includes("analytics"))).toBe(
      false,
    );
    expect(memory.stored()).toEqual(stored);
  });
  it("counts an emptied store as a change once it kept a purpose from the stored decision", async () => {
    const memory = sharedStore();
    const a = await tabPermittingAnalytics(memory);
    const b = tab("b", memory.store);
    await b.initialize();
    expect(outcomeOf(await b.acceptAll())).toEqual(COMMITTED);
    await settle();
    expect(outcomeOf(await a.acceptAll())).toEqual(NOT_WRITTEN);
    await settle();
    expect(permitted(a)).toEqual(["analytics"]);

    // Another page, the site or the visitor removes the stored decision.
    memory.empty();

    // As for any tab that holds a decision, so the page reloads and nothing
    // keeps running with nothing stored.
    expect(await a.adoptStoredDecision()).toBe("unavailable");
  });

  it("counts an emptied store as a change also after a decision ran out while it held none", async () => {
    const memory = sharedStore();
    const a = await tabPermittingAnalytics(memory);
    /** Another tab's Accept all beats tab A's, which keeps analytics. */
    const beaten = async (name: string) => {
      const other = tab(name, memory.store);
      await other.initialize();
      expect(outcomeOf(await other.acceptAll())).toEqual(COMMITTED);
      await settle();
      expect(outcomeOf(await a.acceptAll())).toEqual(NOT_WRITTEN);
      await settle();
      expect(permitted(a)).toEqual(["analytics"]);
    };
    await beaten("b");
    clock.now += DAY_MS;
    await a.refresh();
    await settle();
    expect(permitted(a)).toEqual([]);
    expect(outcomeOf(await a.savePreferences(["analytics"]))).toEqual(
      COMMITTED,
    );
    await settle();
    await beaten("c");

    memory.empty();

    expect(await a.adoptStoredDecision()).toBe("unavailable");
  });

  it("still counts an emptied store as unchanged when it kept nothing", async () => {
    const memory = sharedStore();
    const a = await tabPermittingAnalytics(memory);
    const b = tab("b", memory.store);
    await b.initialize();
    expect(outcomeOf(await b.rejectAll())).toEqual(COMMITTED);
    await settle();
    expect(outcomeOf(await a.acceptAll())).toEqual(NOT_WRITTEN);
    await settle();
    expect(permitted(a)).toEqual([]);

    memory.empty();

    expect(await a.adoptStoredDecision()).toBe("unchanged");
  });

  it("keeps nothing when its retry's write loses to another tab's refusal", async () => {
    const memory = sharedStore();
    const a = await tabPermittingAnalytics(memory);
    const b = tab("b", memory.store);
    await b.initialize();
    expect(outcomeOf(await b.acceptAll())).toEqual(COMMITTED);
    await settle();
    expect(outcomeOf(await a.acceptAll())).toEqual(NOT_WRITTEN);
    await settle();
    expect(permitted(a)).toEqual(["analytics"]);
    // Another tab's Reject all, which lands just before tab A's retry writes
    // over the store another page emptied.
    const elsewhere = sharedStore();
    const c = tab("c", elsewhere.store);
    await c.initialize();
    expect(outcomeOf(await c.rejectAll())).toEqual(COMMITTED);
    const refusal = elsewhere.stored();
    if (refusal === null) throw new Error("The refusal must be stored.");
    memory.empty();
    memory.landBeforeNextWrite(refusal);

    const result = await a.retryPendingGrant();
    await settle();

    expect(outcomeOf(result).codes).toContain("grant-write-conflict");
    expect(permitted(a)).toEqual([]);
    expect(memory.stored()).toEqual(refusal);
  });
  it("still counts an emptied store as unchanged where an opt-out region's default runs with no decision", async () => {
    const memory = sharedStore();
    // A visitor in California, a region the site lists as opt-out.
    const a = tab("a", memory.store, {
      regionProfile: {
        optOutPurposeIds: ["analytics"],
        optOutRegions: ["US"],
        region: "US-CA",
      },
    });
    await a.initialize();
    await settle();
    expect(permitted(a)).toEqual(["analytics"]);
    expect(a.getSnapshot().record).toBeUndefined();

    expect(await a.adoptStoredDecision()).toBe("unchanged");
  });
  it("keeps nothing when its retry finds the stored decision unreadable", async () => {
    const a = await beatenTabWithFailingReads(() =>
      Promise.resolve({ reason: "invalid-record", status: "invalid" }),
    );

    const result = await a.retryPendingGrant();
    await settle();

    expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual([]);
  });

  it("keeps what it permits when its retry's read of the store fails", async () => {
    const a = await beatenTabWithFailingReads(() =>
      Promise.reject(new Error("The store cannot be read.")),
    );

    const result = await a.retryPendingGrant();
    await settle();

    expect(outcomeOf(result)).toEqual({
      codes: ["grant-readback-invalid"],
      outcome: "pending",
    });
    expect(permitted(a)).toEqual(["analytics"]);
  });

  it("keeps what the stored decision grants while another tab restores it", async () => {
    const memory = sharedStore();
    const a = await tabPermittingAnalytics(memory);
    const b = tab("b", memory.store);
    await b.initialize();
    expect(outcomeOf(await b.acceptAll())).toEqual(COMMITTED);
    await settle();
    const accepted = memory.stored()?.record;
    if (accepted === undefined) {
      throw new Error("The Accept all must be stored.");
    }
    // Another tab announces the stored decision again, so the store marks it
    // as being restored.
    memory.landBeforeNextWrite({
      pendingGrant: { kind: "restore", transitionId: "restore-1" },
      record: accepted,
    });

    expect(
      outcomeOf(await a.savePreferences(["advertising", "analytics"])),
    ).toEqual(NOT_WRITTEN);
    await settle();

    expect(permitted(a)).toEqual(["analytics"]);
  });

  it("still counts an emptied store as unchanged when its own failed save emptied it", async () => {
    const memory = sharedStore();
    let failWrites = false;
    const a = tab("a", {
      ...memory.store,
      compareAndSet: (expected, candidate) =>
        failWrites
          ? Promise.reject(new Error("The storage quota is exceeded."))
          : memory.store.compareAndSet(expected, candidate),
    });
    await a.initialize();
    expect(
      outcomeOf(await a.savePreferences(["analytics", "personalization"])),
    ).toEqual(COMMITTED);
    await settle();
    failWrites = true;

    const narrowing = await a.savePreferences(["analytics"]);
    await settle();
    expect(narrowing.outcome).toBe("pending");
    expect(permitted(a)).toEqual(["analytics"]);
    expect(memory.stored()).toBeNull();

    // No other tab is involved: the tab emptied the store itself.
    expect(await a.adoptStoredDecision()).toBe("unchanged");
  });

  it("counts an emptied store as a change after its retry's failed read kept the purpose", async () => {
    const memory = sharedStore();
    let failing = false;
    const a = tab("a", {
      ...memory.store,
      read: () =>
        failing
          ? Promise.reject(new Error("The store cannot be read."))
          : memory.store.read(),
    });
    await a.initialize();
    expect(outcomeOf(await a.savePreferences(["analytics"]))).toEqual(
      COMMITTED,
    );
    await settle();
    const b = tab("b", memory.store);
    await b.initialize();
    expect(outcomeOf(await b.acceptAll())).toEqual(COMMITTED);
    await settle();
    expect(outcomeOf(await a.acceptAll())).toEqual(NOT_WRITTEN);
    await settle();
    failing = true;
    expect(outcomeOf(await a.retryPendingGrant())).toEqual({
      codes: ["grant-readback-invalid"],
      outcome: "pending",
    });
    await settle();
    expect(permitted(a)).toEqual(["analytics"]);
    failing = false;

    memory.empty();

    expect(await a.adoptStoredDecision()).toBe("unavailable");
  });

  it("keeps nothing when its retry's write loses and it then finds no stored decision", async () => {
    const memory = sharedStore();
    let emptyAfterConflict = false;
    const a = tab("a", {
      ...memory.store,
      compareAndSet: async (expected, candidate) => {
        const result = await memory.store.compareAndSet(expected, candidate);
        if (emptyAfterConflict && result.status !== "written") {
          emptyAfterConflict = false;
          memory.empty();
        }
        return result;
      },
    });
    await a.initialize();
    expect(outcomeOf(await a.savePreferences(["analytics"]))).toEqual(
      COMMITTED,
    );
    await settle();
    const b = tab("b", memory.store);
    await b.initialize();
    expect(outcomeOf(await b.acceptAll())).toEqual(COMMITTED);
    await settle();
    expect(outcomeOf(await a.acceptAll())).toEqual(NOT_WRITTEN);
    await settle();
    expect(permitted(a)).toEqual(["analytics"]);
    // Another page empties the store; another tab's Accept all lands just
    // before tab A's retry writes, and is gone again when tab A reads.
    const elsewhere = sharedStore();
    const c = tab("c", elsewhere.store);
    await c.initialize();
    expect(outcomeOf(await c.acceptAll())).toEqual(COMMITTED);
    const accepted = elsewhere.stored();
    if (accepted === null) throw new Error("The Accept all must be stored.");
    memory.empty();
    memory.landBeforeNextWrite(accepted);
    emptyAfterConflict = true;

    const result = await a.retryPendingGrant();
    await settle();

    expect(outcomeOf(result).codes).toContain("grant-write-conflict");
    expect(permitted(a)).toEqual([]);
    expect(memory.stored()).toBeNull();
  });
});
