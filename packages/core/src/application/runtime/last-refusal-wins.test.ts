import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  type ConsentRuntimeTransitionEffect,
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

// The visitor's last choice counts. A refusal that finds a refusal stored has
// nothing to write, and still ends every acceptance made before it, also one
// that waits for the page start or for an earlier refusal.

type Choice = "accept" | "nothing" | "reject" | "save" | "withdraw";

const choose: Record<Choice, (client: OpenCookie) => Promise<unknown>> = {
  accept: (client) => client.acceptAll(),
  nothing: (client) => client.savePreferences([]),
  reject: (client) => client.rejectAll(),
  save: (client) => client.savePreferences(["analytics"]),
  withdraw: (client) => client.withdrawConsent(),
};

const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const turns = async (count: number) => {
  for (let turn = 0; turn < count; turn += 1) await Promise.resolve();
};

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

function memoryStore(answers: () => Promise<void>) {
  let durable: PersistedConsentState | null = null;
  const equal = (expected: PersistedConsentState | null) =>
    durable === null || expected === null
      ? durable === expected
      : persistedConsentStatesEqual(durable, expected);
  const store: DecisionStore = {
    clear: async () => {
      await answers();
      durable = null;
    },
    clearIfCurrent: async (expected) => {
      await answers();
      if (!equal(expected)) return "conflict";
      durable = null;
      return "cleared";
    },
    compareAndSet: async (expected, candidate) => {
      await answers();
      if (!equal(expected)) return { status: "conflict" };
      durable = candidate;
      return { status: "written" };
    },
    read: async () => {
      await answers();
      return durable === null
        ? { status: "missing" }
        : { state: durable, status: "stored" };
    },
  };
  return { store, stored: () => durable };
}

/** A page over a store that takes `delay` milliseconds, or no time at all. */
async function page(delay: number, stored?: Choice) {
  let slow = false;
  const memory = memoryStore(() =>
    slow && delay ? pause(delay) : Promise.resolve(),
  );
  const heard: Record<string, readonly string[]> = {};
  let generated = 0;
  const create = () =>
    createOpenCookie({
      broadcast: ({ runtime }: ConsentRuntimeTransitionEffect) => {
        heard["broadcast"] = runtime.permittedPurposeIds;
        return Promise.resolve();
      },
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => 1_000,
      reconcile: ({ runtime }: ConsentRuntimeTransitionEffect) => {
        heard["reconcile"] = runtime.permittedPurposeIds;
        return Promise.resolve();
      },
      ...runtimePolicy(),
      store: memory.store,
    });
  if (stored) {
    const earlier = create();
    await earlier.initialize();
    await choose[stored](earlier);
  }
  slow = true;
  return { client: create(), heard, memory };
}

async function expectRefused(
  { client, heard, memory }: Awaited<ReturnType<typeof page>>,
  choices: readonly Promise<unknown>[],
) {
  await Promise.all(choices);
  await pause(1);
  expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  expect(client.getSnapshot().pendingGrant).toBeUndefined();
  expect(client.getSnapshot().lastPersistenceStatus).not.toBe("pending");
  expect(memory.stored()?.pendingGrant).toBeUndefined();
  expect(Object.values(memory.stored()?.record?.decisions ?? {})).not.toContain(
    "granted",
  );
  for (const permits of Object.values(heard)) expect(permits).toEqual([]);
}

const GRANTS = ["accept", "save"] as const;
const REFUSALS = ["reject", "nothing", "withdraw"] as const;

describe.each(GRANTS)("%s, then a refusal while the page starts", (grant) => {
  it.each(REFUSALS)("ends on %s when a refusal is stored", async (refusal) => {
    const started = await page(3, "reject");
    void started.client.initialize();
    const choices = [
      choose[grant](started.client),
      choose[refusal](started.client),
    ];
    await expect(choices[0]).resolves.toMatchObject({ outcome: "invalidated" });
    await expectRefused(started, choices);
  });

  it("ends on a withdrawal when nothing is stored", async () => {
    const started = await page(3);
    void started.client.initialize();
    await expectRefused(started, [
      choose[grant](started.client),
      choose.withdraw(started.client),
    ]);
  });
});

describe.each(GRANTS)("a refusal, %s, then a refusal", (grant) => {
  const ORDERS = REFUSALS.flatMap((first) =>
    REFUSALS.map((last) => [first, last] as const),
  );

  it.each(ORDERS)(
    "ends on the last one while the page starts: %s, %s",
    async (first, last) => {
      for (const stored of [undefined, "accept", "reject"] as const) {
        const started = await page(3, stored);
        void started.client.initialize();
        await expectRefused(started, [
          choose[first](started.client),
          choose[grant](started.client),
          choose[last](started.client),
        ]);
      }
    },
  );

  // Twelve gaps a test: all of them in one run into the time limit on a slow
  // machine once the code is instrumented for mutation testing.
  const CLOSE_ORDERS = ORDERS.flatMap(([first, last]) =>
    (["started", "starting"] as const).flatMap((state) =>
      [0, 12].map((from) => [first, last, state, from] as const),
    ),
  );

  it.each(CLOSE_ORDERS)(
    "ends on the last one however close they are: %s, %s, page %s, gaps from %i",
    async (first, last, state, from) => {
      for (let gap = from; gap < from + 12; gap += 1) {
        const current = await page(0, "accept");
        const start = current.client.initialize();
        if (state === "started") await start;
        const choices = [choose[first](current.client)];
        await turns(gap);
        choices.push(choose[grant](current.client));
        await turns(gap % 5);
        choices.push(choose[last](current.client));
        await expectRefused(current, choices);
      }
    },
  );
});

it.each(GRANTS)(
  "a choice after the refusal still counts: %s",
  async (grant) => {
    const started = await page(3, "reject");
    void started.client.initialize();
    const choices = [
      choose.accept(started.client),
      choose.reject(started.client),
      choose[grant](started.client),
    ];
    await Promise.all(choices);
    await expect(choices[2]).resolves.toMatchObject({ outcome: "committed" });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      grant === "save" ? ["analytics"] : ["analytics", "personalization"],
    );
  },
);

it.each(REFUSALS)(
  "shows an earlier refusal as saved once %s changed nothing",
  async (last) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const memory = memoryStore(() => Promise.resolve());
    let generated = 0;
    const client = createOpenCookie({
      broadcast: ({ runtime }) =>
        runtime.permittedPurposeIds.length ? Promise.resolve() : held,
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => 1_000,
      ...runtimePolicy(),
      store: memory.store,
    });
    await client.initialize();
    await client.acceptAll();
    const first = client.rejectAll();
    await pause(1);
    await choose[last](client);
    release();
    await expect(first).resolves.toMatchObject({ outcome: "committed" });
    expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
  },
);
