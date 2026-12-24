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

// A refusal does not wait for the site's own callback, so the visitor can accept
// again while that callback is still busy. When it ends, it hears the acceptance
// after the refusal, but reconcile only once that acceptance counts: it may start
// what the visitor allowed.

type Port = "broadcast" | "reconcile";

const PORTS = ["broadcast", "reconcile"] as const;

const REFUSALS = {
  "reject all": (client: OpenCookie) => client.rejectAll(),
  "save nothing": (client: OpenCookie) => client.savePreferences([]),
  withdraw: (client: OpenCookie) => client.withdrawConsent(),
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 2));

const refusals = Object.keys(REFUSALS) as (keyof typeof REFUSALS)[];

const CASES = PORTS.flatMap((port) =>
  refusals.map((refusal) => [port, refusal] as const),
);

function runtimePolicy(more: readonly string[]) {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: ["analytics", "personalization", ...more].map((id) => ({ id })),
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
  let writes = true;
  const slow: { write?: (() => Promise<void>) | undefined } = {};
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
      const { write } = slow;
      slow.write = undefined;
      await write?.();
      if (!equal(expected)) return { status: "conflict" as const };
      if (!writes) throw new Error("The store is full.");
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
    failWrites: () => {
      writes = false;
    },
    slow,
    store,
    stored: () => durable,
  };
}

/** A page that accepted everything; `inside.call` holds the next port call. */
async function acceptedPage(more: readonly string[] = []) {
  const memory = memoryStore();
  const failing = new Set<Port>();
  // Calls that fail, and what a reconcile that has applied still waits for.
  const fails: string[] = [];
  const onReconcile: Record<string, () => Promise<void>> = {};
  const heard: string[] = [];
  const receipts: string[] = [];
  // What the last finished broadcast said, and what reconcile then hears.
  const signals: string[] = [];
  const inside: { call?: (() => Promise<unknown>) | undefined } = {};
  const applied: Partial<Record<Port, string>> = {};
  const purposes: Partial<Record<Port, string>> = {};
  const answer: { receipt?: () => Promise<void> } = {};
  const clock = { now: 1_000 };
  let generated = 0;
  const port =
    (name: Port) =>
    async ({ record, runtime }: ConsentRuntimeTransitionEffect) => {
      const permits = runtime.permittedPurposeIds.join("+") || "nothing";
      heard.push(`${name} ${permits}`);
      if (name === "reconcile")
        signals.push(`${String(purposes.broadcast)}, ${permits}`);
      if (failing.has(name) || fails.includes(`${name} ${permits}`)) {
        throw new Error(`The ${name} port is unavailable.`);
      }
      const { call } = inside;
      inside.call = undefined;
      await call?.();
      applied[name] = record?.method ?? "none";
      purposes[name] = permits;
      if (name === "reconcile") await onReconcile[permits]?.();
    };
  const create = (hears: boolean) =>
    createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => clock.now,
      receipt: ({ method }) => {
        receipts.push(method);
        return answer.receipt?.() ?? Promise.resolve();
      },
      ...(hears
        ? { broadcast: port("broadcast"), reconcile: port("reconcile") }
        : {}),
      ...runtimePolicy(more),
      store: memory.store,
    });
  const client = create(true);
  await client.initialize();
  await client.acceptAll();
  heard.length = 0;
  receipts.length = 0;
  return {
    answer,
    another: () => create(false),
    applied,
    client,
    clock,
    failing,
    fails,
    heard,
    inside,
    memory,
    onReconcile,
    purposes,
    receipts,
    signals,
  };
}

const hold = () => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    held,
    release: () => {
      release();
    },
  };
};

type Page = Awaited<ReturnType<typeof acceptedPage>>;

/** Refuses while `port` is busy, then accepts while its broadcast is busy. */
async function acceptDuringRefusal(
  page: Page,
  port: Port,
  refusal: keyof typeof REFUSALS,
) {
  const refused = hold();
  const accepted = hold();
  const busy = () => refused.held;
  page.inside.call =
    port === "broadcast"
      ? busy
      : () => {
          page.inside.call = busy;
          return Promise.resolve();
        };
  const refusing = REFUSALS[refusal](page.client);
  await settled();
  page.inside.call = () => accepted.held;
  const accepting = page.client.acceptAll();
  await settled();
  page.heard.length = 0;
  return { accepted, accepting, refused, refusing };
}

describe.each(CASES)("a %s that is still busy with %s", (port, refusal) => {
  it("does not start a newer acceptance before that one counts", async () => {
    const page = await acceptedPage();
    const { accepted, accepting, refused, refusing } =
      await acceptDuringRefusal(page, port, refusal);
    refused.release();
    await refusing;
    await settled();
    expect(page.memory.stored()?.pendingGrant).toBeDefined();
    expect(page.heard).not.toContain("reconcile analytics+personalization");
    accepted.release();
    await expect(accepting).resolves.toMatchObject({ outcome: "committed" });
    await settled();
    expect(page.memory.stored()?.pendingGrant).toBeUndefined();
    expect(page.applied).toEqual({
      broadcast: "accept-all",
      reconcile: "accept-all",
    });
  });

  it("never starts an acceptance that is not saved", async () => {
    const page = await acceptedPage();
    const { accepted, accepting, refused, refusing } =
      await acceptDuringRefusal(page, port, refusal);
    refused.release();
    await refusing;
    await settled();
    page.memory.failWrites();
    accepted.release();
    await accepting;
    await settled();
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.heard).not.toContain("reconcile analytics+personalization");
    expect(
      page.heard.filter((call) => call.startsWith("broadcast")).at(-1),
    ).toBe("broadcast nothing");
  });
});

it.each(refusals)(
  "lets reconcile refresh when it hears the acceptance after %s",
  async (refusal) => {
    const page = await acceptedPage();
    const { accepted, accepting, refused, refusing } =
      await acceptDuringRefusal(page, "broadcast", refusal);
    refused.release();
    await refusing;
    // After the acceptance's own reconcile both hear it again: broadcast fails,
    // so the refresh that reconcile asks for has something to repeat.
    page.inside.call = () => {
      page.failing.add("broadcast");
      page.inside.call = () => page.client.refresh();
      return Promise.resolve();
    };
    accepted.release();
    await accepting;
    await settled();
    page.failing.clear();
    await page.client.refresh();
    expect(page.applied).toEqual({
      broadcast: "accept-all",
      reconcile: "accept-all",
    });
    await expect(page.client.rejectAll()).resolves.toMatchObject({
      outcome: "committed",
    });
    await expect(page.client.acceptAll()).resolves.toMatchObject({
      outcome: "committed",
    });
  },
);

describe.each(CASES)(
  "a %s that is still busy with %s of a waiting acceptance",
  (port, refusal) => {
    it("does not start a newer acceptance before that one counts", async () => {
      const page = await acceptedPage();
      await page.client.rejectAll();
      const first = hold();
      const refused = hold();
      const second = hold();
      page.inside.call = () => first.held;
      const waiting = page.client.acceptAll();
      await settled();
      const busy = () => refused.held;
      page.inside.call =
        port === "broadcast"
          ? busy
          : () => {
              page.inside.call = busy;
              return Promise.resolve();
            };
      const refusing = REFUSALS[refusal](page.client);
      await settled();
      const accepting = page.client.acceptAll();
      page.inside.call = () => second.held;
      first.release();
      await settled();
      page.heard.length = 0;
      refused.release();
      await settled();
      if (page.memory.stored()?.pendingGrant) {
        expect(page.heard).not.toContain("reconcile analytics+personalization");
      }
      second.release();
      await Promise.all([waiting, refusing, accepting]);
      await settled();
      expect(page.applied).toEqual({
        broadcast: "accept-all",
        reconcile: "accept-all",
      });
    });
  },
);

it.each(refusals)(
  "sends the signal again before the first reconcile when %s ended late",
  async (refusal) => {
    const page = await acceptedPage();
    const { accepted, accepting, refused, refusing } =
      await acceptDuringRefusal(page, "broadcast", refusal);
    // The acceptance's broadcast has applied and its last write is on its way
    // when the refusal's broadcast ends.
    const writing = hold();
    page.memory.slow.write = () => writing.held;
    accepted.release();
    await settled();
    page.signals.length = 0;
    refused.release();
    await settled();
    expect(page.heard).not.toContain("reconcile analytics+personalization");
    writing.release();
    await expect(accepting).resolves.toMatchObject({ outcome: "committed" });
    await refusing;
    await settled();
    // What counts until then is nothing, and reconcile may hear that again.
    expect(page.signals).toEqual([
      "analytics+personalization, nothing",
      "analytics+personalization, analytics+personalization",
    ]);
  },
);

it.each(refusals)(
  "still ends an acceptance that expires while its signal after %s hangs",
  async (refusal) => {
    const page = await acceptedPage();
    const { accepted, accepting, refused } = await acceptDuringRefusal(
      page,
      "broadcast",
      refusal,
    );
    page.inside.call = () => new Promise(() => undefined);
    refused.release();
    await settled();
    accepted.release();
    await accepting;
    await settled();
    expect(page.purposes.reconcile).toBe("analytics+personalization");
    page.clock.now += 86_400_001;
    await page.client.refresh();
    await settled();
    expect(page.purposes).toEqual({
      broadcast: "nothing",
      reconcile: "nothing",
    });
  },
);

it.each(refusals)(
  "does not start an acceptance that failed while its signal after %s was slow",
  async (refusal) => {
    const page = await acceptedPage();
    const { accepted, accepting, refused, refusing } =
      await acceptDuringRefusal(page, "broadcast", refusal);
    const replayed = hold();
    page.inside.call = () => replayed.held;
    refused.release();
    await settled();
    page.memory.failWrites();
    accepted.release();
    await accepting;
    await settled();
    replayed.release();
    await refusing;
    await settled();
    expect(page.heard).not.toContain("reconcile analytics+personalization");
    expect(page.purposes).toEqual({
      broadcast: "nothing",
      reconcile: "nothing",
    });
  },
);

it("does not start an acceptance that was refused while its signal was slow", async () => {
  const page = await acceptedPage();
  const { accepted, accepting, refused, refusing } = await acceptDuringRefusal(
    page,
    "broadcast",
    "reject all",
  );
  const replayed = hold();
  page.inside.call = () => replayed.held;
  refused.release();
  await settled();
  accepted.release();
  await accepting;
  await settled();
  // The page refuses at once; the answer may wait for the slow signal.
  const again = page.client.rejectAll();
  await settled();
  expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  page.heard.length = 0;
  replayed.release();
  await Promise.all([refusing, again]);
  await settled();
  expect(page.heard).not.toContain("reconcile analytics+personalization");
  expect(page.purposes).toEqual({ broadcast: "nothing", reconcile: "nothing" });
});

it("puts reconcile back on the newest choice at once when an older replay ends late", async () => {
  const page = await acceptedPage();
  const refused = hold();
  page.inside.call = () => refused.held;
  const refusing = page.client.rejectAll();
  await settled();
  await page.client.savePreferences(["analytics"]);
  // The refusal's late broadcast replays analytics, whose reconcile is slow.
  const replayed = hold();
  page.inside.call = () => {
    page.inside.call = () => replayed.held;
    return Promise.resolve();
  };
  refused.release();
  await settled();
  // The newest choice has reconciled when its receipt is still on its way.
  const receipt = hold();
  page.answer.receipt = () => receipt.held;
  const newest = page.client.savePreferences(["personalization"]);
  await settled();
  replayed.release();
  await settled();
  // Not even a receipt that hangs may keep the older choice running.
  expect(page.purposes.reconcile).toBe("personalization");
  receipt.release();
  await Promise.all([refusing, newest]);
  await settled();
  expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
    "personalization",
  ]);
  expect(page.purposes.reconcile).toBe("personalization");
});

it("corrects reconcile to what is left when another tab's choice fails to start", async () => {
  const page = await acceptedPage(["advertising"]);
  const refused = hold();
  page.inside.call = () => refused.held;
  const refusing = page.client.rejectAll();
  await settled();
  await page.client.savePreferences(["analytics", "personalization"]);
  // The refusal's late broadcast replays both purposes to a slow reconcile.
  const replayed = hold();
  page.inside.call = () => {
    page.inside.call = () => replayed.held;
    return Promise.resolve();
  };
  refused.release();
  await settled();
  // The visitor swaps personalization for advertising in another tab. The
  // narrowing is heard; then the broadcast of the wider choice fails.
  const other = page.another();
  await other.initialize();
  await other.savePreferences(["analytics", "advertising"]);
  page.heard.length = 0;
  const correcting = hold();
  page.fails.push(
    "broadcast advertising+analytics",
    "broadcast analytics+advertising",
  );
  // Reconcile hears the narrowing first and the correction second.
  page.onReconcile["analytics"] = () => {
    page.onReconcile["analytics"] = () => correcting.held;
    return Promise.resolve();
  };
  await page.client.adoptStoredDecision();
  await settled();
  expect(page.heard.at(-1)).toBe("reconcile analytics");
  expect(page.purposes.reconcile).toBe("analytics");
  // The older replay ends while the correction is still settling.
  replayed.release();
  await settled();
  correcting.release();
  await refusing;
  await settled();
  expect(page.purposes.reconcile).toBe("analytics");
});

it("takes a refused purpose back while a newer acceptance is still announced", async () => {
  const page = await acceptedPage();
  const refused = hold();
  page.inside.call = () => refused.held;
  const refusing = page.client.rejectAll();
  await settled();
  await page.client.savePreferences(["analytics"]);
  // The refusal's late broadcast replays analytics to a slow reconcile.
  const replayed = hold();
  page.inside.call = () => {
    page.inside.call = () => replayed.held;
    return Promise.resolve();
  };
  refused.release();
  await settled();
  const again = page.client.rejectAll();
  await settled();
  const announced = hold();
  page.inside.call = () => announced.held;
  const newest = page.client.savePreferences(["personalization"]);
  await settled();
  replayed.release();
  await settled();
  expect(page.memory.stored()?.pendingGrant).toBeDefined();
  expect(page.purposes.reconcile).toBe("nothing");
  announced.release();
  await Promise.all([refusing, again, newest]);
  await settled();
  expect(page.purposes.reconcile).toBe("personalization");
});

it("takes back what another tab revoked while its wider choice is still announced", async () => {
  const page = await acceptedPage(["advertising"]);
  const refused = hold();
  page.inside.call = () => refused.held;
  const refusing = page.client.rejectAll();
  await settled();
  await page.client.savePreferences(["analytics", "personalization"]);
  const replayed = hold();
  page.inside.call = () => {
    page.inside.call = () => replayed.held;
    return Promise.resolve();
  };
  refused.release();
  await settled();
  const other = page.another();
  await other.initialize();
  await other.savePreferences(["analytics", "advertising"]);
  // The narrowing is heard first, then the wider choice's broadcast hangs.
  const announced = hold();
  page.onReconcile["analytics"] = () => {
    page.inside.call = () => {
      page.inside.call = () => announced.held;
      return Promise.resolve();
    };
    return Promise.resolve();
  };
  await page.client.adoptStoredDecision();
  await settled();
  replayed.release();
  await settled();
  expect(page.purposes.reconcile).toBe("analytics");
  announced.release();
  await refusing;
  await settled();
  expect(page.purposes.reconcile).toBe("advertising+analytics");
});
