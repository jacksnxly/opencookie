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

// Two tabs of a site share one decision store. When another tab's write
// changes the store first, this tab's choice is not written. The tab then
// reads the store and keeps permitting only what its last decision, the
// stored decision and the choice all grant: nothing starts before its own
// write is read back, and nothing keeps running that the store refuses.

const NOW = 1_700_000_000_000;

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
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

/**
 * What the store answers to the first read after it refused a write. Nothing
 * stored: another page removed the decision just after the refusal.
 */
type AfterRefusal =
  "what it holds" | "a failed read" | "an invalid value" | "nothing stored";

/** One decision store that every tab shares, with the built-in stores' preconditions. */
function sharedStore() {
  let durable: PersistedConsentState | null = null;
  let afterRefusal: AfterRefusal = "what it holds";
  let refused = false;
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
      const failure = decisionStorePreconditionFailure(current(), expected);
      if (failure !== undefined) {
        refused = true;
        return Promise.resolve({ status: failure });
      }
      durable = candidate;
      return Promise.resolve({ status: "written" as const });
    },
    read: () => {
      const answer = refused ? afterRefusal : "what it holds";
      refused = false;
      if (answer === "a failed read") {
        return Promise.reject(new Error("The storage is unavailable."));
      }
      if (answer === "nothing stored") durable = null;
      if (answer === "an invalid value") {
        return Promise.resolve({
          reason: "invalid-record",
          status: "invalid",
        } as const);
      }
      return Promise.resolve(current());
    },
  };
  return {
    answerAfterRefusal: (answer: AfterRefusal) => {
      afterRefusal = answer;
    },
    store,
    stored: () => durable,
  };
}

function hold() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const clock = { now: NOW };

function tab(
  name: string,
  store: DecisionStore,
  ports: Pick<OpenCookieOptions, "broadcast"> = {},
) {
  const { policySnapshot, resourcePolicy } = runtimePolicy();
  let sequence = 0;
  return createOpenCookie({
    ...ports,
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${name}-${kind}-${String((sequence += 1))}`,
    now: () => (clock.now += 1),
    policySnapshot,
    resourcePolicy,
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

const NOT_WRITTEN = { codes: ["grant-write-conflict"], outcome: "pending" };

/** Lets every store call and port the tabs started settle. */
const settle = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });

/**
 * Tab A stores a choice, then tab B loads it, so both permit what it grants.
 * Tab B's broadcast waits while `held` holds it.
 */
async function twoTabs(choice: (client: Tab) => Promise<unknown>) {
  const memory = sharedStore();
  const a = tab("a", memory.store);
  await a.initialize();
  await choice(a);
  await settle();
  const signal: { held?: ReturnType<typeof hold> } = {};
  const b = tab("b", memory.store, {
    broadcast: () => signal.held?.promise ?? Promise.resolve(),
  });
  await b.initialize();
  await settle();
  expect(permitted(b)).toEqual(permitted(a));
  return { a, b, memory, signal };
}

/** Every list of purposes tab A permits from now on, as it publishes it. */
function watch(client: Tab) {
  const seen: (readonly string[])[] = [];
  client.subscribe(() => {
    seen.push(permitted(client));
  });
  return seen;
}

describe("a choice whose write another tab's write beat", () => {
  it("keeps what the stored decision, the tab's last decision and the choice all grant while the other tab's choice is in flight", async () => {
    const { a, b, memory, signal } = await twoTabs((client) =>
      client.savePreferences(["analytics"]),
    );
    expect(permitted(a)).toEqual(["analytics"]);
    signal.held = hold();
    const other = b.acceptAll();
    await settle();
    // The premise: tab B's Accept all is stored as pending, held in its
    // broadcast.
    expect(b.getSnapshot().pendingGrant?.phase).toBe("broadcast");
    const inFlight = memory.stored();
    expect(inFlight?.pendingGrant).toBeDefined();
    const published = watch(a);

    const result = await a.acceptAll();
    await settle();

    expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
    expect(a.getSnapshot().pendingGrant?.phase).toBe("persistence");
    expect(a.getSnapshot().lastPersistenceStatus).toBe("pending");
    expect(permitted(a)).toEqual(["analytics"]);
    expect(published.every((purposes) => purposes.includes("analytics"))).toBe(
      true,
    );
    // Nothing of tab B's choice was written over or cleared.
    expect(memory.stored()).toEqual(inFlight);

    signal.held.release();
    expect(outcomeOf(await other)).toEqual({ codes: [], outcome: "committed" });
    await settle();
    expect(memory.stored()?.pendingGrant).toBeUndefined();
    expect(memory.stored()?.record?.method).toBe("accept-all");
    expect(permitted(a)).toEqual(["analytics"]);
  });

  it("never starts a purpose that only the other tab's stored decision grants", async () => {
    const { a, b, memory } = await twoTabs((client) =>
      client.savePreferences(["analytics"]),
    );
    expect(outcomeOf(await b.acceptAll())).toEqual({
      codes: [],
      outcome: "committed",
    });
    await settle();
    const stored = memory.stored();
    expect(stored?.record?.method).toBe("accept-all");

    const result = await a.acceptAll();
    await settle();

    expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual(["analytics"]);
    expect(memory.stored()).toEqual(stored);
  });

  it("stops what the other tab's stored decision refuses and keeps what it grants", async () => {
    const { a, b, memory } = await twoTabs((client) =>
      client.savePreferences(["advertising", "analytics"]),
    );
    expect(permitted(a)).toEqual(["advertising", "analytics"]);
    expect(outcomeOf(await b.savePreferences(["advertising"]))).toEqual({
      codes: [],
      outcome: "committed",
    });
    await settle();
    const stored = memory.stored();

    const result = await a.acceptAll();
    await settle();

    expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual(["advertising"]);
    expect(memory.stored()).toEqual(stored);
  });

  it.each(["a failed read", "an invalid value", "nothing stored"] as const)(
    "keeps nothing when the store answers %s after refusing the write",
    async (answer) => {
      const { a, b, memory } = await twoTabs((client) =>
        client.savePreferences(["analytics"]),
      );
      expect((await b.acceptAll()).outcome).toBe("committed");
      await settle();
      memory.answerAfterRefusal(answer);

      const result = await a.acceptAll();
      await settle();

      expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
      expect(permitted(a)).toEqual([]);
    },
  );

  it("keeps the same through a retry while the other tab's choice is in flight and after it is stored", async () => {
    const { a, b, memory, signal } = await twoTabs((client) =>
      client.savePreferences(["analytics"]),
    );
    signal.held = hold();
    const other = b.acceptAll();
    await settle();
    expect(outcomeOf(await a.acceptAll())).toEqual(NOT_WRITTEN);
    await settle();
    const published = watch(a);

    const during = await a.retryPendingGrant();
    await settle();

    expect(outcomeOf(during)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual(["analytics"]);

    signal.held.release();
    expect((await other).outcome).toBe("committed");
    await settle();
    const stored = memory.stored();
    expect(stored?.record?.method).toBe("accept-all");

    const after = await a.retryPendingGrant();
    await settle();

    expect(outcomeOf(after)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual(["analytics"]);
    expect(published.every((purposes) => purposes.includes("analytics"))).toBe(
      true,
    );
    expect(memory.stored()).toEqual(stored);
  });

  it("stops what a refusal the other tab stored meanwhile refuses when the choice is retried", async () => {
    const { a, b, memory } = await twoTabs((client) =>
      client.savePreferences(["analytics"]),
    );
    expect((await b.acceptAll()).outcome).toBe("committed");
    await settle();
    expect(outcomeOf(await a.acceptAll())).toEqual(NOT_WRITTEN);
    await settle();
    expect(permitted(a)).toEqual(["analytics"]);
    expect((await b.rejectAll()).outcome).toBe("committed");
    await settle();
    expect(memory.stored()?.record?.method).toBe("reject-all");

    const result = await a.retryPendingGrant();
    await settle();

    expect(outcomeOf(result)).toEqual(NOT_WRITTEN);
    expect(permitted(a)).toEqual([]);
  });
});
