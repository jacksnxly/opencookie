import { expect, it, vi } from "vitest";

import {
  createOpenCookie,
  type ConsentRuntimeTransitionEffect,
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

// A page that starts with a stored acceptance applies it through the site's own
// callbacks, and the start waits for them. Whoever asks the page meanwhile, a
// listener that a callback notifies included, gets an answer that knows about it.

type Client = ReturnType<typeof createOpenCookie>;

type Port = "broadcast" | "reconcile";

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "personalization" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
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
  return {
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: catalogue.policy,
      policyVersion: "policy-1",
    }),
    resourcePolicy: resources.resourcePolicy,
  };
}

function memoryStore() {
  let durable: PersistedConsentState | null = null;
  const equal = (expected: PersistedConsentState | null) =>
    durable === null || expected === null
      ? durable === expected
      : persistedConsentStatesEqual(durable, expected);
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
    compareAndSet: (expected, candidate) => {
      if (!equal(expected)) {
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
  };
  return store;
}

/** A new page over a stored acceptance; `on` answers its port calls. */
async function storedAcceptance(
  on: (name: Port) => Promise<unknown> | undefined,
) {
  const store = memoryStore();
  const clock = { now: 1_000 };
  const heard: string[] = [];
  let generated = 0;
  const create = (ports: Pick<Parameters<typeof createOpenCookie>[0], Port>) =>
    createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => clock.now,
      ...ports,
      ...runtimePolicy(),
      store,
    });
  await create({}).acceptAll();
  const port =
    (name: Port) =>
    async ({ runtime }: ConsentRuntimeTransitionEffect) => {
      heard.push(
        `${name} ${runtime.permittedPurposeIds.join("+") || "nothing"}`,
      );
      await on(name);
    };
  const client = create({
    broadcast: port("broadcast"),
    reconcile: port("reconcile"),
  });
  return { client, clock, heard, other: () => create({}) };
}

const permitted = (client: Client) =>
  client.getSnapshot().runtime.permittedPurposeIds;

const ASKED = {
  "a listener that reconcile notifies": true,
  "another script": false,
};

const askers = Object.keys(ASKED) as (keyof typeof ASKED)[];

type Page = Awaited<ReturnType<typeof storedAcceptance>>;

/**
 * The page is applying its stored acceptance and reconcile is busy when `asker`
 * asks it. Nothing holds reconcile up for the answer.
 */
async function startingPage<Answer>(
  asker: keyof typeof ASKED,
  ask: (page: Page) => Promise<Answer>,
) {
  const asked: Promise<Answer>[] = [];
  let finish: () => void = () => undefined;
  const busy = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let failing = false;
  const page = await storedAcceptance((name) => {
    if (name !== "reconcile") return undefined;
    if (failing) return Promise.reject(new Error("Unavailable."));
    if (ASKED[asker]) asked.push(ask(page));
    return busy;
  });
  const starting = page.client.initialize();
  await vi.waitFor(() => {
    expect(page.heard).toHaveLength(2);
  });
  if (!ASKED[asker]) asked.push(ask(page));
  const answer = Promise.all(asked).then(([first]) => first);
  answer.catch(() => undefined);
  return {
    ...page,
    answer,
    end: async (fails = false) => {
      failing = fails;
      finish();
      await starting;
    },
  };
}

it.each(askers)(
  "adopts what another tab refuses during the start when %s asks",
  async (asker) => {
    const { answer, client, end, other } = await startingPage(asker, (page) =>
      page.client.adoptStoredDecision(),
    );
    const tab = other();
    await tab.initialize();
    await tab.rejectAll();
    await end();
    await expect(answer).resolves.toBe("adopted");
    expect(permitted(client)).toEqual([]);
  },
);

it.each(askers)(
  "tells %s that the choice expired during the start and could not be ended",
  async (asker) => {
    const { answer, client, end } = await startingPage(asker, (page) => {
      page.clock.now += 86_400_001;
      return page.client.refresh();
    });
    await end(true);
    await expect(answer).rejects.toThrow("Unavailable.");
    expect(permitted(client)).toEqual([]);
  },
);
