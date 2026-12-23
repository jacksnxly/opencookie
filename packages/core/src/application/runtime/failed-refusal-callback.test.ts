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

// A refusal counts as soon as it is stored, also when the site's own callback
// fails to apply it. That callback may be the only thing that stops a tracker,
// so it hears the refusal again: on the next refresh, or when the visitor
// refuses once more.

type Port = "broadcast" | "reconcile";

const CODES = {
  broadcast: "denial-signal-broadcast-failed",
  reconcile: "denial-reconcile-failed",
} as const;

const PORTS = ["broadcast", "reconcile"] as const;

const REFUSALS = {
  "reject all": (client: OpenCookie) => client.rejectAll(),
  "save nothing": (client: OpenCookie) => client.savePreferences([]),
  withdraw: (client: OpenCookie) => client.withdrawConsent(),
};

const METHODS = {
  "reject all": "reject-all",
  "save nothing": "granular",
  withdraw: "withdrawal",
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 2));

const refusals = Object.keys(REFUSALS) as (keyof typeof REFUSALS)[];

const CASES = PORTS.flatMap((port) =>
  refusals.map((refusal) => [port, refusal] as const),
);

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
  let writes = true;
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
      if (!writes) return Promise.reject(new Error("The store is full."));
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
  return {
    failWrites: () => {
      writes = false;
    },
    store,
    stored: () => durable,
  };
}

/** A page that accepted everything, whose ports fail while `failing` says so. */
async function acceptedPage() {
  const memory = memoryStore();
  const failing = new Set<Port>();
  const heard: string[] = [];
  const receipts: string[] = [];
  const inside: { call?: (() => Promise<unknown>) | undefined } = {};
  const applied: Partial<Record<Port, string>> = {};
  const clock = { now: 1_000 };
  let generated = 0;
  const port =
    (name: Port) =>
    async ({ record, runtime }: ConsentRuntimeTransitionEffect) => {
      const permits = runtime.permittedPurposeIds.join("+") || "nothing";
      heard.push(`${name} ${permits}`);
      if (failing.has(name)) {
        throw new Error(`The ${name} port is unavailable.`);
      }
      const { call } = inside;
      inside.call = undefined;
      await call?.();
      applied[name] = record?.method ?? "none";
    };
  const create = (hears: boolean) =>
    createOpenCookie({
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => clock.now,
      receipt: ({ method }) => {
        receipts.push(method);
        return Promise.resolve();
      },
      ...(hears
        ? { broadcast: port("broadcast"), reconcile: port("reconcile") }
        : {}),
      ...runtimePolicy(),
      store: memory.store,
    });
  const client = create(true);
  await client.initialize();
  await client.acceptAll();
  heard.length = 0;
  receipts.length = 0;
  return {
    another: () => create(false),
    applied,
    client,
    clock,
    failing,
    heard,
    inside,
    memory,
    receipts,
  };
}

describe.each(CASES)("a %s that fails to apply %s", (port, refusal) => {
  async function refused() {
    const page = await acceptedPage();
    page.failing.add(port);
    await expect(REFUSALS[refusal](page.client)).resolves.toMatchObject({
      diagnostics: [{ code: CODES[port] }],
      outcome: "degraded",
    });
    expect(page.receipts).toHaveLength(1);
    page.heard.length = 0;
    return page;
  }

  it("hears it again on the next refresh, and only once more", async () => {
    const { client, failing, heard, receipts } = await refused();
    failing.clear();
    await client.refresh();
    expect(heard).toEqual([`${port} nothing`]);
    await client.refresh();
    expect(heard).toEqual([`${port} nothing`]);
    expect(receipts).toHaveLength(1);
  });

  it("fails the refresh that cannot repeat it, and stays due", async () => {
    const { client, failing, heard } = await refused();
    await expect(client.refresh()).rejects.toThrow(
      `The ${port} port is unavailable.`,
    );
    failing.clear();
    await client.refresh();
    expect(heard).toEqual([`${port} nothing`, `${port} nothing`]);
  });

  // Refusing after a withdrawal stores a new decision. Any other repeat has
  // nothing to write.
  const outcome = (second: string) =>
    refusal === "withdraw" && second !== "withdraw" ? "committed" : "unchanged";

  it.each(refusals)("hears it again on %s", async (second) => {
    const { client, failing, heard, memory, receipts } = await refused();
    const stored = memory.stored();
    failing.clear();
    await expect(REFUSALS[second](client)).resolves.toMatchObject({
      outcome: outcome(second),
    });
    await settled();
    expect(heard).toContain(`${port} nothing`);
    expect(client.getSnapshot()).toMatchObject({
      lastPersistenceStatus: "confirmed",
      runtime: { permittedPurposeIds: [] },
    });
    if (outcome(second) === "unchanged") {
      expect(heard).toEqual([`${port} nothing`]);
      expect(memory.stored()).toBe(stored);
      expect(receipts).toHaveLength(1);
    }
    heard.length = 0;
    await client.refresh();
    expect(heard).toEqual([]);
  });

  it("stays due when a second refusal cannot repeat it either", async () => {
    const { client, failing, heard } = await refused();
    await REFUSALS[refusal](client);
    await settled();
    expect(heard).toEqual([`${port} nothing`]);
    failing.clear();
    await client.refresh();
    expect(heard).toEqual([`${port} nothing`, `${port} nothing`]);
  });

  it("keeps the stored refusal when the store can no longer write", async () => {
    const { client, failing, memory } = await refused();
    const stored = memory.stored();
    failing.clear();
    memory.failWrites();
    await REFUSALS[refusal](client);
    await settled();
    expect(memory.stored()).toBe(stored);
  });

  it("stores and receipts a second refusal over a newer acceptance", async () => {
    const { another, client, failing, memory, receipts } = await refused();
    failing.clear();
    const other = another();
    await other.initialize();
    await other.acceptAll();
    receipts.length = 0;
    await expect(REFUSALS[refusal](client)).resolves.toMatchObject({
      outcome: "committed",
    });
    expect(memory.stored()?.record).toMatchObject({
      decisions: { analytics: "denied", personalization: "denied" },
      method: METHODS[refusal],
    });
    expect(receipts).toEqual([METHODS[refusal]]);
  });

  it("can be refused again from the callback that hears it", async () => {
    const { client, failing, inside } = await refused();
    failing.clear();
    inside.call = () => REFUSALS[refusal](client);
    await REFUSALS[refusal](client);
    await settled();
    await expect(client.refresh()).resolves.toBeDefined();
    await expect(client.acceptAll()).resolves.toMatchObject({
      outcome: "committed",
    });
  });

  it("does not hear it again after a newer acceptance", async () => {
    const { client, failing, heard } = await refused();
    failing.clear();
    await client.acceptAll();
    heard.length = 0;
    await client.refresh();
    expect(heard).toEqual([]);
  });
});

describe.each(CASES)("a %s that failed on %s", (port, refusal) => {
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

  it("hears it on refresh while an acceptance never ends", async () => {
    const page = await acceptedPage();
    await page.client.rejectAll();
    const { held, release } = hold();
    page.inside.call = () => held;
    const accepting = page.client.acceptAll();
    await settled();
    page.failing.add(port);
    await REFUSALS[refusal](page.client);
    page.failing.clear();
    page.heard.length = 0;
    await page.client.refresh();
    expect(page.heard).toContain(`${port} nothing`);
    release();
    await accepting;
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  it("hears it again when another tab refused as well", async () => {
    const page = await acceptedPage();
    page.failing.add(port);
    await REFUSALS[refusal](page.client);
    page.failing.clear();
    const other = page.another();
    await other.initialize();
    await other.acceptAll();
    await REFUSALS[refusal](other);
    page.heard.length = 0;
    await REFUSALS[refusal](page.client);
    expect(page.heard).toContain(`${port} nothing`);
  });

  it("ends on a newer refusal when it applies the older one late", async () => {
    const page = await acceptedPage();
    page.failing.add(port);
    await page.client.withdrawConsent();
    page.failing.clear();
    const { held, release } = hold();
    page.inside.call = () => held;
    const repeated = page.client.refresh();
    await settled();
    await page.client.rejectAll();
    release();
    await repeated;
    await settled();
    expect(page.applied[port]).toBe("reject-all");
  });

  it("stays due when it applies the older one late and fails on the newer", async () => {
    const page = await acceptedPage();
    page.failing.add(port);
    await page.client.withdrawConsent();
    page.failing.clear();
    const { held, release } = hold();
    page.inside.call = () => held;
    const repeated = page.client.refresh();
    await settled();
    await page.client.rejectAll();
    page.failing.add(port);
    release();
    await expect(repeated).rejects.toThrow(port);
    expect(page.applied[port]).toBe("withdrawal");
    page.failing.clear();
    await page.client.refresh();
    expect(page.applied[port]).toBe("reject-all");
  });

  it("ends on a newer refusal when it applies the older one late and fails", async () => {
    const page = await acceptedPage();
    page.failing.add(port);
    await page.client.withdrawConsent();
    page.failing.clear();
    let fail: (error: Error) => void = () => undefined;
    page.inside.call = () => {
      page.applied[port] = "withdrawal";
      return new Promise((_, reject) => {
        fail = reject;
      });
    };
    const repeated = page.client.refresh();
    await settled();
    await page.client.rejectAll();
    page.applied[port] = "withdrawal";
    fail(new Error("Applied, then failed."));
    await repeated.catch(() => undefined);
    await settled();
    expect(page.applied[port]).toBe("reject-all");
  });

  it("ends on a newer refusal while an acceptance never ends", async () => {
    const page = await acceptedPage();
    await page.client.rejectAll();
    const acceptance = hold();
    // The acceptance has counted when its reconcile never answers.
    page.inside.call = () => {
      page.inside.call = () => acceptance.held;
      return Promise.resolve();
    };
    const accepting = page.client.acceptAll();
    await settled();
    expect(page.memory.stored()?.pendingGrant).toBeUndefined();
    page.failing.add(port);
    await expect(page.client.withdrawConsent()).resolves.toMatchObject({
      outcome: "degraded",
    });
    page.failing.clear();
    const repeat = hold();
    page.inside.call = () => repeat.held;
    const repeated = page.client.refresh();
    await settled();
    await page.client.rejectAll();
    repeat.release();
    await repeated;
    expect(page.applied[port]).toBe("reject-all");
    acceptance.release();
    await accepting;
  });

  it("is heard before a newer acceptance starts", async () => {
    const page = await acceptedPage();
    page.failing.add(port);
    await REFUSALS[refusal](page.client);
    page.failing.clear();
    const { held, release } = hold();
    page.inside.call = () => held;
    const repeated = page.client.refresh();
    await settled();
    page.heard.length = 0;
    const accepting = page.client.acceptAll();
    await settled();
    expect(page.heard).toEqual([]);
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    release();
    await repeated;
    await accepting;
    expect(page.heard).toEqual([
      "broadcast analytics+personalization",
      "reconcile analytics+personalization",
    ]);
    expect(page.applied[port]).toBe("accept-all");
  });

  it("does not keep the other callback from hearing a newer refusal", async () => {
    const page = await acceptedPage();
    const other = port === "broadcast" ? "reconcile" : "broadcast";
    page.failing.add(port);
    await page.client.withdrawConsent();
    page.failing.clear();
    const { held, release } = hold();
    page.inside.call = () => held;
    const repeated = page.client.refresh();
    await settled();
    page.failing.add(other);
    await expect(page.client.rejectAll()).resolves.toMatchObject({
      outcome: "degraded",
    });
    page.failing.clear();
    page.heard.length = 0;
    await page.client.refresh();
    expect(page.heard).toEqual([`${other} nothing`]);
    release();
    await repeated;
  });
});

it("repeats to both callbacks a refusal that neither applied", async () => {
  const { client, failing, heard } = await acceptedPage();
  for (const port of PORTS) failing.add(port);
  await client.rejectAll();
  failing.clear();
  heard.length = 0;
  await client.refresh();
  expect(heard).toEqual(["broadcast nothing", "reconcile nothing"]);
});

it.each(refusals)(
  "does not repeat a refusal that was applied on %s",
  async (second) => {
    const { client, heard, receipts } = await acceptedPage();
    await client.rejectAll();
    await REFUSALS.withdraw(client);
    heard.length = 0;
    receipts.length = 0;
    await expect(REFUSALS[second](client)).resolves.toMatchObject({
      outcome: "unchanged",
    });
    await client.refresh();
    expect(heard).toEqual([]);
    expect(receipts).toEqual([]);
  },
);

it.each(PORTS)(
  "does not make an unchanged save wait for a %s that failed on it",
  async (port) => {
    const { another, client, failing, heard } = await acceptedPage();
    const other = another();
    await other.initialize();
    await other.savePreferences(["analytics"]);
    failing.add(port);
    await client.adoptStoredDecision();
    await settled();
    failing.clear();
    heard.length = 0;
    await expect(client.savePreferences(["analytics"])).resolves.toMatchObject({
      outcome: "unchanged",
    });
    expect(heard).toEqual([]);
    await client.refresh();
    expect(heard).toEqual([`${port} analytics`]);
  },
);

it("lets reconcile refresh while a failed acceptance is repeated", async () => {
  const { another, client, failing, heard, inside } = await acceptedPage();
  const other = another();
  await other.initialize();
  await other.savePreferences(["analytics"]);
  failing.add("broadcast").add("reconcile");
  await client.adoptStoredDecision();
  await settled();
  failing.delete("reconcile");
  inside.call = () => client.refresh();
  await expect(client.refresh()).rejects.toThrow("broadcast");
  failing.clear();
  heard.length = 0;
  await client.refresh();
  expect(heard).toContain("broadcast analytics");
});

it.each(PORTS)(
  "lets a %s that hears a refusal again refresh after it expired",
  async (port) => {
    const { client, clock, failing, inside } = await acceptedPage();
    failing.add(port);
    await client.rejectAll();
    failing.clear();
    inside.call = () => {
      clock.now += 2 * 86_400_000;
      return client.refresh();
    };
    await client.refresh();
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    await expect(client.acceptAll()).resolves.toMatchObject({
      outcome: "committed",
    });
  },
);

it("lets a reconcile that hears an acceptance again refresh after it expired", async () => {
  const { another, client, clock, failing, heard, inside } =
    await acceptedPage();
  const other = another();
  await other.initialize();
  await other.savePreferences(["analytics"]);
  failing.add("reconcile");
  await client.adoptStoredDecision();
  await settled();
  failing.clear();
  inside.call = () => {
    clock.now += 2 * 86_400_000;
    return client.refresh();
  };
  await client.refresh();
  await settled();
  expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  expect(heard.slice(-2).sort()).toEqual([
    "broadcast nothing",
    "reconcile nothing",
  ]);
});

it("sends the signal before it reconciles when it repeats an acceptance", async () => {
  const { another, client, failing, heard } = await acceptedPage();
  const other = another();
  await other.initialize();
  await other.savePreferences(["analytics"]);
  failing.add("broadcast").add("reconcile");
  await client.adoptStoredDecision();
  await settled();
  failing.clear();
  heard.length = 0;
  await client.refresh();
  expect(heard).toEqual(["broadcast analytics", "reconcile analytics"]);
});

it("repeats a running acceptance's signal once that acceptance ends", async () => {
  const { applied, client, failing, inside } = await acceptedPage();
  const releases: (() => void)[] = [];
  const held = () =>
    new Promise<void>((resolve) => {
      releases.push(resolve);
    });
  inside.call = held;
  const refusing = client.withdrawConsent();
  await settled();
  // The acceptance's broadcast answers, its reconcile does not yet.
  inside.call = () => {
    inside.call = held;
    return Promise.resolve();
  };
  const accepting = client.acceptAll();
  await settled();
  failing.add("broadcast");
  releases[0]?.();
  await settled();
  failing.clear();
  expect(applied.broadcast).toBe("withdrawal");
  await client.refresh();
  releases[1]?.();
  await refusing;
  await accepting;
  await settled();
  expect(client.getSnapshot().runtime.permittedPurposeIds).toHaveLength(2);
  expect(applied.broadcast).toBe("accept-all");
});
