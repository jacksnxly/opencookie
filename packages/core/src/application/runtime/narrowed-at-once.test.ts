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

// A purpose the visitor turns off stops when they save, not when a slow store
// has answered. What they add still waits for the store.

type Client = ReturnType<typeof createOpenCookie>;

/** `disclosure` changes what analytics tells the visitor, so it needs a new answer. */
function runtimePolicy(version = "policy-1", disclosure = "Uses analytics.") {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ disclosure, id: "analytics" }, { id: "personalization" }],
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
      policyVersion: version,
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
  return { page, release };
}

it.each([
  { after: ["analytics"], before: ["analytics", "personalization"] },
  { after: ["personalization"], before: ["analytics"] },
])(
  "permits only what $before and $after share while the store is slow",
  async ({ after, before }) => {
    const { page, release } = await pageWith(before);
    const choice = page.savePreferences(after);
    await turn();

    expect(permitted(page)).toEqual(before.filter((id) => after.includes(id)));
    // A choice is being applied; nothing is pending in the store yet.
    expect(page.getSnapshot().grantActivation).toBe("pending");
    expect(page.getSnapshot().pendingGrant).toBeUndefined();

    release();
    await expect(choice).resolves.toMatchObject({ outcome: "committed" });
    expect(permitted(page)).toEqual(after);
    expect(page.getSnapshot().grantActivation).toBe("active");
  },
);

it("keeps what a wider choice also permits while the store is slow", async () => {
  const { page, release } = await pageWith(["analytics"]);
  let notified = 0;
  page.subscribe(() => {
    notified += 1;
  });
  const choice = page.acceptAll();
  await turn();

  expect(permitted(page)).toEqual(["analytics"]);
  expect(notified).toBe(0);

  release();
  await expect(choice).resolves.toMatchObject({ outcome: "committed" });
  expect(permitted(page)).toEqual(["analytics", "personalization"]);
});

it("still asks again after a policy change until the choice is stored", async () => {
  const { hold, release, store } = memoryStore();
  let generated = 0;
  const previous = runtimePolicy();
  const current = runtimePolicy("policy-2", "Uses analytics differently.");
  const page = (policy: typeof current): Client =>
    createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => 1_000,
      policyHistory: [policy.policySnapshot, previous.policySnapshot],
      ...policy,
      store,
    });
  await page(previous).acceptAll();
  const client = page(current);
  await client.initialize();
  const before = client.getSnapshot();
  expect(before.runtime.policyReconciliation?.prompt).toBe(true);
  expect(permitted(client)).toEqual(["personalization"]);
  hold(1);

  const choice = client.savePreferences(["analytics"]);
  await turn();

  const { record, runtime } = client.getSnapshot();
  expect(permitted(client)).toEqual([]);
  expect(record).toEqual(before.record);
  expect(runtime.policyReconciliation).toEqual(
    before.runtime.policyReconciliation,
  );
  expect(runtime.accessConsent).toEqual(before.runtime.accessConsent);

  release();
  await expect(choice).resolves.toMatchObject({ outcome: "committed" });
  expect(permitted(client)).toEqual(["analytics"]);
  expect(client.getSnapshot().runtime.policyReconciliation?.prompt).toBe(false);
});

it("tells the site about a refusal at once although a narrowed choice is still being saved", async () => {
  const { hold, release, store } = memoryStore();
  const heard: (readonly string[])[] = [];
  let generated = 0;
  const page = createOpenCookie({
    broadcast: (effect) => {
      heard.push(effect.runtime.permittedPurposeIds);
      return Promise.resolve();
    },
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String(++generated)}`,
    now: () => 1_000,
    ...runtimePolicy(),
    store,
  });
  await page.initialize();
  await page.savePreferences(["analytics"]);
  expect(heard.at(-1)).toEqual(["analytics"]);
  hold(1);

  const narrowed = page.savePreferences(["personalization"]);
  await turn();
  // The refusal's own save is slow as well.
  hold(1);
  const refusal = page.rejectAll();
  await turn();
  expect(heard.at(-1)).toEqual([]);

  release();
  await expect(refusal).resolves.toMatchObject({ outcome: "committed" });
  await narrowed;
  expect(permitted(page)).toEqual([]);
  expect(heard.at(-1)).toEqual([]);
});
