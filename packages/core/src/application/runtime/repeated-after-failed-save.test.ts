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

// A visitor who clicks again while a slow store is failing their first save
// means it. The second click must not share the failure of the first.

type Client = ReturnType<typeof createOpenCookie>;

// The tests run in Node, whose types this package does not load.
declare const process: Record<
  "off" | "on",
  (event: "unhandledRejection", hear: (error: unknown) => void) => void
>;

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "marketing" }],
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

/**
 * Pages over one store. The first write of each acceptance waits for `finish`,
 * which can fail it. All other writes go through.
 */
function site(region = "DE") {
  const writes: ((result: "fails" | "works") => void)[] = [];
  let count = 0;
  let durable: PersistedConsentState | null = null;
  const behaviour = {
    cleans: true,
    down: false,
    holds: true,
    reusesIds: false,
  };
  const clock = { now: 1_000 };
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
      if (!behaviour.cleans) return Promise.reject(new Error("No cleanup."));
      if (!equal(expected)) return Promise.resolve("conflict" as const);
      durable = null;
      return Promise.resolve("cleared" as const);
    },
    compareAndSet: async (expected, candidate) => {
      if (candidate.pendingGrant?.kind === "decision") {
        count += 1;
        if (behaviour.down) throw new Error("The store is down.");
        if (behaviour.holds) {
          const result = await new Promise<"fails" | "works">((resolve) => {
            writes.push(resolve);
          });
          if (result === "fails") throw new Error("The store is down.");
        }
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
  let generated = 0;
  let correcting: Promise<void> | undefined;
  let expiring: Promise<void> | undefined;
  const load = async (onBroadcast?: () => void): Promise<Client> => {
    const client = createOpenCookie({
      broadcast: async () => {
        onBroadcast?.();
        await correcting;
      },
      consentDurationMs: 86_400_000,
      idGenerator: (kind) =>
        behaviour.reusesIds ? kind : `${kind}-${String(++generated)}`,
      now: () => clock.now,
      reconcile: async ({ runtime }) => {
        if (runtime.consentEvaluation.status === "expired") await expiring;
      },
      regionProfile: {
        optOutPurposeIds: ["analytics", "marketing"],
        optOutRegions: ["US"],
        region,
      },
      ...runtimePolicy(),
      store,
    });
    await client.initialize();
    return client;
  };
  const hold = (set: (held: Promise<void>) => void) => {
    let release = () => {};
    set(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    return release;
  };
  return {
    behaviour,
    clock,
    /** Ends the write under way and lets the page go on. */
    finish: async (result: "fails" | "works") => {
      const write = writes.shift();
      if (!write) throw new Error("No write is under way.");
      write(result);
      await turn();
    },
    /** Holds the callback that hears a failed choice, until it is released. */
    holdCallback: () =>
      hold((held) => {
        correcting = held;
      }),
    /** Holds the callback that hears of an expired choice. */
    holdExpiry: () =>
      hold((held) => {
        expiring = held;
      }),
    load,
    writes: () => count,
  };
}

const permitted = (client: Client) =>
  client.getSnapshot().runtime.permittedPurposeIds;

it("saves a choice made again while its first save is failing", async () => {
  const { finish, load, writes } = site();
  const page = await load();

  const first = page.acceptAll();
  await turn();
  const second = page.acceptAll();
  await turn();
  await finish("fails");
  await expect(first).resolves.toMatchObject({ outcome: "pending" });
  await finish("works");

  await expect(second).resolves.toMatchObject({ outcome: "committed" });
  expect(writes()).toBe(2);
  expect(permitted(page)).toEqual(["analytics", "marketing"]);
  expect(permitted(await load())).toEqual(["analytics", "marketing"]);
});

it("saves a choice made again after its first save has failed, while the page still hears of it", async () => {
  const { finish, holdCallback, load } = site();
  const page = await load();

  const first = page.savePreferences(["analytics"]);
  await turn();
  const release = holdCallback();
  await finish("fails");
  const second = page.savePreferences(["analytics"]);
  await turn();
  release();
  await first;
  await turn();
  await finish("works");

  await expect(second).resolves.toMatchObject({ outcome: "committed" });
  expect(permitted(page)).toEqual(["analytics"]);
});

it("keeps a purpose off on the next page when a visitor in an opt-out region turned it off twice", async () => {
  const { finish, load } = site("US-CA");
  const page = await load();
  expect(permitted(page)).toEqual(["analytics", "marketing"]);

  const first = page.savePreferences(["analytics"]);
  await turn();
  const second = page.savePreferences(["analytics"]);
  await turn();
  await finish("fails");
  await finish("works");
  await Promise.all([first, second]);

  expect(permitted(await load())).toEqual(["analytics"]);
});

it("tries once more for all clicks that waited for the same failing save", async () => {
  const { finish, load, writes } = site();
  const page = await load();

  const clicks = [page.acceptAll()];
  await turn();
  clicks.push(page.acceptAll(), page.acceptAll());
  await turn();
  await finish("fails");
  await finish("fails");

  for (const { outcome } of await Promise.all(clicks)) {
    expect(outcome).toBe("pending");
  }
  expect(writes()).toBe(2);
  expect(permitted(page)).toEqual([]);
});

it("gives a click that joins the second try no third one, and saves the next click", async () => {
  const { finish, load, writes } = site();
  const page = await load();

  void page.acceptAll();
  await turn();
  const second = page.acceptAll();
  await turn();
  await finish("fails");
  const third = page.acceptAll();
  await turn();
  await finish("fails");
  await expect(second).resolves.toMatchObject({ outcome: "pending" });
  await expect(third).resolves.toMatchObject({ outcome: "pending" });
  expect(writes()).toBe(2);

  const next = page.acceptAll();
  await turn();
  await finish("works");
  await expect(next).resolves.toMatchObject({ outcome: "committed" });
  expect(permitted(page)).toEqual(["analytics", "marketing"]);
});

it.each(["listener", "callback"] as const)(
  "stops when a site's %s repeats the choice on every failure",
  async (from) => {
    const { behaviour, load, writes } = site();
    behaviour.down = true;
    // The limit ends the test when the page would go on for ever.
    let calls = 0;
    const repeat = () => {
      if (calls < 20 && !permitted(page).length) {
        calls += 1;
        void page.acceptAll();
      }
    };
    const page = await load(from === "callback" ? repeat : undefined);
    if (from === "listener") page.subscribe(repeat);

    await page.acceptAll();
    await turn();

    expect(writes()).toBe(2);
    expect(permitted(page)).toEqual([]);
  },
);

it("saves the last of two quick clicks when the try they share fails too", async () => {
  const { finish, load, writes } = site();
  const page = await load();

  const first = page.acceptAll();
  await turn();
  await finish("fails");
  await first;
  void page.acceptAll();
  const third = page.acceptAll();
  await turn();
  await finish("fails");
  await finish("works");

  await expect(third).resolves.toMatchObject({ outcome: "committed" });
  expect(writes()).toBe(3);
  expect(permitted(page)).toEqual(["analytics", "marketing"]);
});

it("saves only once when the first save works", async () => {
  const { finish, load, writes } = site();
  const page = await load();

  const first = page.acceptAll();
  await turn();
  const second = page.acceptAll();
  await turn();
  await finish("works");

  await expect(first).resolves.toMatchObject({ outcome: "committed" });
  await expect(second).resolves.toMatchObject({ outcome: "committed" });
  expect(writes()).toBe(1);
});

it("does not try an acceptance again after a refusal made since", async () => {
  const { finish, load, writes } = site();
  const page = await load();

  const first = page.acceptAll();
  await turn();
  const second = page.acceptAll();
  await turn();
  const refusal = page.rejectAll();
  await turn();
  await finish("fails");

  await expect(refusal).resolves.toMatchObject({ outcome: "committed" });
  await expect(first).resolves.toMatchObject({ outcome: "invalidated" });
  await expect(second).resolves.toMatchObject({ outcome: "invalidated" });
  expect(writes()).toBe(1);
  expect(permitted(page)).toEqual([]);
  expect(permitted(await load())).toEqual([]);
});

it.each([
  { ids: "its own id", reusesIds: false },
  { ids: "the same id", reusesIds: true },
])(
  "does not answer with another choice that is waiting by then with $ids",
  async ({ reusesIds }) => {
    const { behaviour, finish, holdCallback, load } = site();
    behaviour.reusesIds = reusesIds;
    const page = await load();
    const before = page.savePreferences(["marketing"]);
    await turn();
    await finish("works");
    await before;

    const first = page.savePreferences(["analytics"]);
    await turn();
    const second = page.savePreferences(["analytics"]);
    await turn();
    const release = holdCallback();
    behaviour.cleans = false;
    await finish("fails");
    const newer = page.savePreferences(["marketing"]);
    await turn();
    release();

    await expect(newer).resolves.toMatchObject({ outcome: "committed" });
    await expect(first).resolves.toMatchObject({ outcome: "pending" });
    await expect(second).resolves.toMatchObject({ outcome: "pending" });
    expect(permitted(page)).toEqual(["marketing"]);
  },
);

it("leaves no error unhandled when a repeated choice fails after an expiry answered it", async () => {
  const { behaviour, clock, holdExpiry, load } = site();
  const page = await load();
  behaviour.holds = false;
  await page.acceptAll();
  const unhandled: unknown[] = [];
  const hear = (error: unknown) => {
    unhandled.push(error);
  };
  process.on("unhandledRejection", hear);

  const release = holdExpiry();
  clock.now += 86_400_000;
  const refresh = page.refresh();
  await turn();
  for (const { outcome } of [
    await page.savePreferences(["analytics"]),
    await page.savePreferences(["analytics"]),
  ]) {
    expect(outcome).toBe("pending");
  }
  clock.now = Number.NaN;
  release();
  await refresh;
  await turn();
  process.off("unhandledRejection", hear);

  expect(unhandled).toEqual([]);
});

it("saves a choice repeated while its first save fails during an expiry", async () => {
  const { behaviour, clock, finish, holdExpiry, load } = site("US-CA");
  const page = await load();
  behaviour.holds = false;
  await page.acceptAll();
  behaviour.holds = true;

  const release = holdExpiry();
  clock.now += 86_400_000;
  const refresh = page.refresh();
  await turn();
  void page.savePreferences(["analytics"]);
  await turn();
  void page.savePreferences(["analytics"]);
  await turn();
  await finish("fails");
  behaviour.holds = false;
  release();
  await refresh;
  await turn();

  expect(permitted(await load())).toEqual(["analytics"]);
});

it("tries again for a new pair of clicks after an earlier second try failed", async () => {
  const { finish, load, writes } = site("US-CA");
  const page = await load();
  const twice = async () => {
    const clicks = [page.savePreferences(["analytics"])];
    await turn();
    clicks.push(page.savePreferences(["analytics"]));
    await turn();
    return clicks;
  };

  const before = await twice();
  await finish("fails");
  await finish("fails");
  await Promise.all(before);
  const [, second] = await twice();
  await finish("fails");
  await finish("works");

  await expect(second).resolves.toMatchObject({ outcome: "committed" });
  expect(writes()).toBe(4);
  expect(permitted(await load())).toEqual(["analytics"]);
});
