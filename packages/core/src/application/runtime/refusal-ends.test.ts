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

// A refusal replaces an acceptance that is still being saved. When the store
// then holds something else, the refusal starts over once, on what it holds.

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
  let release: () => void = () => undefined;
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
          release = resolve;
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
      release();
    },
    store,
  };
}

/** An earlier choice: only the refusal's own end matters here. */
const ignore = (choice: Promise<unknown>) => {
  choice.catch(() => undefined);
};

/** Two tabs over a stored acceptance. `slow` is the write that is held. */
async function tabs(slow: number) {
  const { hold, release, store } = memoryStore();
  let reads = 0;
  let generated = 0;
  const tab = (): Client =>
    createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      // A choice that starts over without end never lets another task run, not
      // even a test's time limit. A clock that fails ends it.
      now: () => {
        reads += 1;
        if (reads > 300) throw new Error("The choice starts over without end.");
        return 1_000;
      },
      ...runtimePolicy(),
      store,
    });
  await tab().acceptAll();
  const page = tab();
  const other = tab();
  await page.initialize();
  await other.initialize();
  reads = 0;
  hold(slow);
  const ends = async (choice: Promise<{ readonly outcome: string }>) => {
    await turn();
    release();
    await expect(choice).resolves.toMatchObject({ outcome: "committed" });
    expect(page.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    const next = tab();
    await next.initialize();
    expect(next.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  };
  return { ends, other, page };
}

it.each(["rejectAll", "withdrawConsent"] as const)(
  "%s ends after quick choices whose last save is slow",
  async (refuse) => {
    const { ends, page } = await tabs(2);
    ignore(page.withdrawConsent());
    ignore(page.rejectAll());
    ignore(page.acceptAll());
    await turn();

    await ends(page[refuse]());
  },
);

it.each(["rejectAll", "withdrawConsent"] as const)(
  "%s ends when another tab saved while this page's save is slow",
  async (refuse) => {
    const { ends, other, page } = await tabs(3);
    ignore(page.savePreferences(["personalization"]));
    ignore(other.savePreferences(["personalization"]));
    ignore(page.savePreferences(["analytics"]));
    ignore(other.acceptAll());
    await turn();

    await ends(page[refuse]());
  },
);
