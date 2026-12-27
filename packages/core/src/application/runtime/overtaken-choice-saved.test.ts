import { afterEach, beforeEach, expect, it, vi } from "vitest";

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

// The visitor's last choice counts, on the page and on the next page load, also
// while a slow store still answers an earlier choice. The delays below are the
// smallest that once ended on another choice.

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

interface Delays {
  /** Milliseconds after conditional clear number n was asked. */
  readonly clears?: readonly number[];
  /** Milliseconds after read number n was asked. */
  readonly reads?: readonly number[];
  /** Milliseconds before write number n is stored. */
  readonly writes?: readonly number[];
  /** The number of the write that fails. */
  readonly fails?: number;
}

/** A site's store with delays, and the pages that load over it. */
function site({ clears = [], fails, reads = [], writes = [] }: Delays) {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "marketing" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const { policy } = catalogue;
  const defined = defineResourcePolicy({
    policy,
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
  if (!defined.ok) throw new Error("Resource policy must be valid.");
  const { resourcePolicy } = defined;
  let durable: PersistedConsentState | null = null;
  const equal = (expected: PersistedConsentState | null) =>
    durable === null || expected === null
      ? durable === expected
      : persistedConsentStatesEqual(durable, expected);
  let clear = 0;
  let read = 0;
  let write = 0;
  const store: DecisionStore = {
    clear: () => {
      durable = null;
      return Promise.resolve();
    },
    clearIfCurrent: async (expected) => {
      const delay = clears[clear++];
      if (delay) await pause(delay);
      if (!equal(expected)) return "conflict";
      durable = null;
      return "cleared";
    },
    compareAndSet: async (expected, candidate) => {
      const number = write++;
      const delay = writes[number];
      if (delay) await pause(delay);
      if (number === fails) throw new Error("The store failed.");
      if (!equal(expected)) return { status: "conflict" };
      durable = candidate;
      return { status: "written" };
    },
    read: async () => {
      const found = durable;
      const delay = reads[read++];
      if (delay) await pause(delay);
      return found === null
        ? { status: "missing" }
        : { state: found, status: "stored" };
    },
  };
  let generated = 0;
  /** What the site's own functions do. */
  const host = {
    broadcast: () => Promise.resolve(),
    id: (kind: string) => `${kind}-${String(++generated)}`,
  };
  const receipts: number[] = [];
  const load = async () => {
    const client = createOpenCookie({
      broadcast: () => host.broadcast(),
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => host.id(kind),
      now: () => 1_000,
      policySnapshot: createPolicySnapshot({
        catalogueRevision: "catalogue-1",
        policy,
        policyVersion: "policy-1",
      }),
      receipt: ({ revision }) => {
        receipts.push(revision);
        return Promise.resolve();
      },
      reconcile: () => Promise.resolve(),
      resourcePolicy,
      store,
    });
    await client.initialize();
    return client;
  };
  return { host, load, receipts, stored: () => durable?.record };
}

const BOTH = ["analytics", "marketing"];
const ONE = ["analytics"];
const OTHER = ["marketing"];
const NONE: readonly string[] = [];
const WITHDRAW = "withdraw";

/** Choices, the milliseconds after each one, and the store's delays. */
type Schedule = readonly [
  name: string,
  choices: readonly (readonly string[] | typeof WITHDRAW)[],
  gaps: readonly number[],
  delays: Delays,
];

const REPEATED = { reads: [0, 0, 1, 0, 0, 0, 1] };
const SCHEDULES: readonly Schedule[] = [
  [
    "a narrower save that repeats an overtaken one",
    [BOTH, ONE, BOTH, ONE],
    [0, 1, 1],
    REPEATED,
  ],
  [
    "a wider save that repeats an overtaken one",
    [ONE, BOTH, ONE, BOTH],
    [0, 1, 1],
    REPEATED,
  ],
  [
    "another save that repeats an overtaken one",
    [OTHER, ONE, OTHER, ONE],
    [0, 1, 1],
    REPEATED,
  ],
  [
    "a refusal repeated while an acceptance is being written",
    [NONE, BOTH, NONE],
    [0, 1],
    { writes: [0, 1] },
  ],
  [
    "the same acceptance after a refusal",
    [BOTH, NONE, BOTH],
    [1, 0],
    { reads: [0, 0, 0, 1, 1, 0, 1] },
  ],
  [
    "a narrower save after a refusal",
    [BOTH, NONE, ONE],
    [1, 0],
    { reads: [0, 0, 0, 1, 1, 1] },
  ],
  [
    "a save after a refusal that overtook two others",
    [BOTH, OTHER, NONE, ONE],
    [0, 1, 0],
    { reads: [0, 0, 0, 1, 1] },
  ],
  [
    "a withdrawal while an acceptance is being written",
    [NONE, BOTH, WITHDRAW],
    [0, 1],
    { writes: [0, 1] },
  ],
  [
    "a save after a withdrawal that overtook another",
    [NONE, ONE, WITHDRAW, OTHER],
    [0, 1, 0],
    { reads: [0, 1] },
  ],
  [
    "a save after a refusal that overtook another being written",
    [NONE, ONE, NONE, OTHER],
    [0, 1, 0],
    { reads: [0, 1], writes: [0, 1, 0, 1] },
  ],
  [
    "a withdrawal while a refusal still ends two acceptances",
    [OTHER, BOTH, NONE, WITHDRAW],
    [0, 1, 1],
    { reads: [0, 0, 0, 1], writes: [0, 1] },
  ],
  [
    "a withdrawal repeated while an overtaken acceptance is staged",
    [NONE, BOTH, OTHER, WITHDRAW, WITHDRAW],
    [5, 0, 2, 1],
    { reads: [0, 0, 0, 3, 3], writes: [0, 0, 0, 0, 2, 1, 1] },
  ],
  [
    "a refusal repeated after one that could not be saved",
    [ONE, NONE, NONE],
    [1, 0],
    { fails: 1, reads: [0, 1], writes: [1] },
  ],
];

it.each(SCHEDULES)(
  "counts on the page and after a reload: %s",
  async (...schedule) => {
    const [, choices, gaps, delays] = schedule;
    const { load } = site(delays);
    const first = load();
    const chosen = first.then(async (client) => {
      const outcomes = [];
      for (const [index, choice] of choices.entries()) {
        outcomes.push(
          choice === WITHDRAW
            ? client.withdrawConsent()
            : choice.length
              ? client.savePreferences(choice)
              : client.rejectAll(),
        );
        const gap = gaps[index];
        if (gap) await pause(gap);
      }
      return Promise.all(outcomes);
    });
    await vi.advanceTimersByTimeAsync(50);

    const outcomes = await chosen;
    const last = choices.at(-1) === WITHDRAW ? NONE : choices.at(-1);
    const client = await first;
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual(last);
    expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
    expect(outcomes.at(-1)?.outcome).toBe("committed");

    const reloaded = load();
    await vi.advanceTimersByTimeAsync(50);
    expect((await reloaded).getSnapshot().runtime.permittedPurposeIds).toEqual(
      last,
    );
  },
);

it("leaves a receipt for the revision a repeated refusal stores", async () => {
  const { load, receipts, stored } = site({ writes: [0, 3] });
  const loaded = load();
  await vi.advanceTimersByTimeAsync(1);
  const client = await loaded;
  await client.rejectAll();
  const saved = client.savePreferences(BOTH);
  await vi.advanceTimersByTimeAsync(1);
  const withdrawn = client.withdrawConsent();
  await vi.advanceTimersByTimeAsync(20);

  await expect(saved).resolves.toMatchObject({ outcome: "invalidated" });
  await expect(withdrawn).resolves.toMatchObject({ outcome: "committed" });
  expect(stored()?.revision).toBe(2);
  expect(receipts).toEqual([1, 2]);
});

it.each([
  ["refusal", "rejectAll"],
  ["withdrawal", "withdrawConsent"],
] as const)(
  "permits nothing after a reload when a repeated %s cannot be saved",
  async (_, refuse) => {
    const { load } = site({ clears: [0, 0, 1], fails: 2, writes: [0, 2] });
    const loaded = load();
    await vi.advanceTimersByTimeAsync(1);
    const client = await loaded;
    await client.rejectAll();
    void client.savePreferences(BOTH);
    await vi.advanceTimersByTimeAsync(1);
    const refused = client[refuse]();
    await vi.advanceTimersByTimeAsync(50);

    await expect(refused).resolves.toMatchObject({ outcome: "degraded" });
    const reloaded = load();
    await vi.advanceTimersByTimeAsync(50);
    const { runtime } = (await reloaded).getSnapshot();
    expect(runtime.permittedPurposeIds).toEqual([]);
  },
);

it("keeps a narrower choice made again after a refusal gave a wider one back", async () => {
  const { host, load, stored } = site({});
  const client = await load();
  await client.savePreferences(ONE);

  // The wider choice waits for its broadcast. A refusal then ends in the
  // site's own id function, so the wider choice stands again and waits.
  const { broadcast, id } = host;
  host.broadcast = () => pause(1_000);
  const wider = client.savePreferences(BOTH);
  await vi.advanceTimersByTimeAsync(5);
  host.broadcast = broadcast;
  host.id = () => {
    throw new Error("The site's id function failed.");
  };
  const refusal = expect(client.rejectAll()).rejects.toThrow(
    "The site's id function failed.",
  );
  await vi.advanceTimersByTimeAsync(5);
  await refusal;
  host.id = id;
  expect(client.getSnapshot().pendingGrant).toBeDefined();

  const narrower = client.savePreferences(ONE);
  await vi.runAllTimersAsync();

  await expect(narrower).resolves.toMatchObject({ outcome: "committed" });
  expect((await wider).outcome).toBe("invalidated");
  expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual(ONE);
  expect(stored()?.decisions).toEqual({
    analytics: "granted",
    marketing: "denied",
  });
  expect((await load()).getSnapshot().runtime.permittedPurposeIds).toEqual(ONE);
});
