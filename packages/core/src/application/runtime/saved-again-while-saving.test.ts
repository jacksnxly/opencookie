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

// A visitor can save again while a slow store still holds their first save.
// The first save must not write over the second one.

type Client = ReturnType<typeof createOpenCookie>;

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

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A store shared by all tabs. `hold(n)` holds the nth write from then on. */
function memoryStore() {
  const held: (() => void)[] = [];
  let until = 0;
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
    compareAndSet: async (expected, candidate) => {
      until -= 1;
      if (until === 0) {
        await new Promise<void>((resolve) => {
          held.push(resolve);
        });
      }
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
  return {
    hold: (write: number) => {
      until = write;
    },
    release: () => {
      for (const resume of held.splice(0)) resume();
    },
    store,
  };
}

const permitted = (client: Client) =>
  client.getSnapshot().runtime.permittedPurposeIds;

/** A page with a stored choice of `before`. Its next write is held. */
async function pageWith(before: readonly string[]) {
  const { hold, release, store } = memoryStore();
  let generated = 0;
  const tab = (): Client =>
    createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => 1_000,
      ...runtimePolicy(),
      store,
    });
  await tab().savePreferences(before);
  const page = tab();
  await page.initialize();
  expect(permitted(page)).toEqual(before);
  hold(1);
  return { page, release, store };
}

it.each(["savePreferences", "acceptAll"] as const)(
  "stores %s with both purposes although a save with one is still being stored",
  async (again) => {
    const { page, release, store } = await pageWith([
      "analytics",
      "personalization",
    ]);

    const first = page.savePreferences(["analytics"]);
    await turn();
    const second =
      again === "acceptAll"
        ? page.acceptAll()
        : page.savePreferences(["analytics", "personalization"]);
    await turn();
    release();

    await expect(second).resolves.toMatchObject({ outcome: "committed" });
    await first;
    expect(permitted(page)).toEqual(["analytics", "personalization"]);
    await expect(store.read()).resolves.toMatchObject({
      state: {
        record: {
          decisions: { analytics: "granted", personalization: "granted" },
        },
      },
      status: "stored",
    });
  },
);
