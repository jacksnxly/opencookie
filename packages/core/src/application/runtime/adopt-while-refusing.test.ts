import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";

// A saved refusal still has to run its broadcast, cleanup and receipt. A tab
// that loads in that time can write the older acceptance back over it. The
// refusing tab then puts its refusal back, however long those ports take.

const KEY = "opencookie.consent";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Port = "broadcast" | "receipt" | "reconcile";

function tab(
  name: string,
  storage: Map<string, string>,
  clock: { now: number },
) {
  const held = new Map<Port, Promise<void>>();
  const announced: (readonly string[])[] = [];
  const disk = {
    afterWrite: () => undefined as unknown,
    beforeWrite: () => undefined as unknown,
    full: false,
    reads: undefined as Promise<void> | undefined,
    taken: false,
    unsure: false,
    writeMs: 0,
  };
  const port = (id: Port) => () => held.get(id) ?? Promise.resolve();
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: ["analytics", "marketing"].map((id) => ({
      dataCategoryIds: ["usage-event"],
      disclosure: "Understand aggregate site usage.",
      id,
      label: id,
      operationIds: ["aggregate-measurement"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["session"],
    })),
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: ["analytics", "marketing"].map((id) => ({
      access: "optional" as const,
      id: `${id}-script`,
      purposeIds: [id],
      serviceId: "measurement-service",
    })),
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) {
    throw new Error("Test resource policy must be valid.");
  }
  const store = createLocalStorageDecisionStore({
    key: KEY,
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      removeItem: (key) => {
        storage.delete(key);
      },
      setItem: (key, value) => {
        if (disk.full) throw new Error("quota exceeded");
        storage.set(key, value);
      },
    },
  });
  let sequence = 0;
  const client = createOpenCookie({
    broadcast: ({ runtime }) => {
      announced.push(runtime.permittedPurposeIds);
      return port("broadcast")();
    },
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => clock.now,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: "policy-1",
    }),
    receipt: port("receipt"),
    reconcile: port("reconcile"),
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: {
      ...store,
      compareAndSet: async (expected, next) => {
        if (disk.writeMs) await wait(disk.writeMs);
        disk.beforeWrite();
        if (disk.taken) return { status: "conflict" };
        const answer = await store.compareAndSet(expected, next);
        disk.afterWrite();
        return disk.unsure ? { status: "readback-mismatch" } : answer;
      },
      read: async () => {
        const held = disk.reads;
        disk.reads = undefined;
        await held;
        return store.read();
      },
    },
  });
  return {
    announced,
    client,
    disk,
    hold: (id: Port) => {
      let release: () => void = () => undefined;
      held.set(
        id,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return () => {
        held.delete(id);
        release();
      };
    },
  };
}

type Client = ReturnType<typeof tab>["client"];

const REFUSALS = [
  ["reject all", (client: Client) => client.rejectAll()],
  ["withdrawal", (client: Client) => client.withdrawConsent()],
  ["empty save", (client: Client) => client.savePreferences([])],
] as const;
const PORTS = ["broadcast", "reconcile", "receipt"] as const;

async function expectRefusalStays(
  { client }: { client: Client },
  storage: Map<string, string>,
  clock: { now: number },
  refused: string | undefined,
) {
  expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  expect(storage.get(KEY)).toBe(refused);
  const next = tab("next", storage, clock);
  await next.client.initialize();
  expect(next.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
}

describe("a refusal overwritten while its own ports still run", () => {
  it.each(
    REFUSALS.flatMap(([name, refuse]) =>
      PORTS.flatMap((port) =>
        [false, true].map((staged) => [name, port, staged, refuse] as const),
      ),
    ),
  )(
    "puts back a %s during its %s (grant still staged: %s)",
    async (_name, port, staged, refuse) => {
      const storage = new Map<string, string>();
      const clock = { now: 1_700_000_000_000 };
      const page = tab("page", storage, clock);
      await page.client.initialize();
      await page.client.acceptAll();
      const old = storage.get(KEY) ?? "";
      clock.now += 1_000;
      const release = page.hold(port);
      const refusal = refuse(page.client);
      await wait(20);
      const refused = storage.get(KEY);
      expect(refused).not.toBe(old);
      storage.set(
        KEY,
        staged
          ? JSON.stringify({
              ...(JSON.parse(old) as object),
              pendingGrant: {
                kind: "restore",
                transitionId: "transition-start",
              },
            })
          : old,
      );

      await expect(page.client.adoptStoredDecision()).resolves.toBe(
        "unchanged",
      );
      await expectRefusalStays(page, storage, clock, refused);
      release();
      await refusal;
      await expectRefusalStays(page, storage, clock, refused);
    },
  );
});

async function saving(
  refuse: (client: Client) => Promise<unknown>,
  port: Port,
) {
  const storage = new Map<string, string>();
  const clock = { now: 1_700_000_000_000 };
  const page = tab("page", storage, clock);
  await page.client.initialize();
  await page.client.acceptAll();
  const old = storage.get(KEY) ?? "";
  clock.now += 1_000;
  const release = page.hold(port);
  const saved = refuse(page.client);
  await wait(20);
  return { clock, old, page, release, saved, storage };
}

describe("a narrower choice overwritten while its own ports still run", () => {
  it.each(["reconcile", "receipt"] as const)(
    "is put back during its %s",
    async (port) => {
      const { clock, old, page, release, saved, storage } = await saving(
        (client) => client.savePreferences(["analytics"]),
        port,
      );
      const narrower = storage.get(KEY);
      expect(narrower).not.toContain("pendingGrant");
      storage.set(KEY, old);

      await expect(page.client.adoptStoredDecision()).resolves.toBe(
        "unchanged",
      );
      release();
      await saved;
      expect(storage.get(KEY)).toBe(narrower);
      expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
        "analytics",
      ]);
      const next = tab("next", storage, clock);
      await next.client.initialize();
      expect(next.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
        "analytics",
      ]);
    },
  );
});

describe("what a page does not do while its refusal's ports still run", () => {
  it("does not take over a newer acceptance", async () => {
    const { clock, page, release, saved, storage } = await saving(
      (client) => client.rejectAll(),
      "broadcast",
    );
    const other = tab("other", storage, clock);
    await other.client.initialize();
    clock.now += 1_000;
    await other.client.acceptAll();
    const accepted = storage.get(KEY);

    await expect(page.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    release();
    await saved;
    expect(storage.get(KEY)).toBe(accepted);
  });

  it("does not take an emptied store for its own refusal", async () => {
    const { page, release, saved, storage } = await saving(
      (client) => client.rejectAll(),
      "broadcast",
    );
    storage.delete(KEY);

    await expect(page.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    release();
    await saved;
    expect(storage.has(KEY)).toBe(false);
  });
});

describe("a refusal made while the first acceptance is still being sent", () => {
  it.each(REFUSALS)(
    "puts back a %s over that acceptance",
    async (_name, refuse) => {
      const storage = new Map<string, string>();
      const clock = { now: 1_700_000_000_000 };
      const page = tab("page", storage, clock);
      await page.client.initialize();
      const release = page.hold("broadcast");
      const acceptance = page.client.acceptAll();
      await wait(20);
      const staged = storage.get(KEY) ?? "";
      expect(staged).toContain("pendingGrant");
      // Another tab that loads now finishes that acceptance, but later.
      const loading = new Map([[KEY, staged]]);
      const other = tab("other", loading, clock);
      await other.client.initialize();
      const accepted = loading.get(KEY) ?? "";
      expect(accepted).not.toContain("pendingGrant");

      clock.now += 1_000;
      const refusal = refuse(page.client);
      await wait(20);
      release();
      await Promise.allSettled([acceptance, refusal]);
      const refused = storage.get(KEY);
      expect(page.client.getSnapshot().record).not.toBeNull();
      storage.set(KEY, accepted);

      await expect(page.client.adoptStoredDecision()).resolves.toBe(
        "unchanged",
      );
      await expectRefusalStays(page, storage, clock, refused);
    },
  );
});

describe("a refusal that is not stored yet", () => {
  it("is not answered with the wider choice it replaces", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const page = tab("page", storage, clock);
    await page.client.initialize();
    await page.client.savePreferences(["analytics"]);
    const narrower = storage.get(KEY) ?? "";
    clock.now += 1_000;
    await page.client.acceptAll();
    clock.now += 1_000;
    page.disk.writeMs = 100;
    const refusal = page.client.rejectAll();
    await wait(20);
    page.disk.writeMs = 0;
    storage.set(KEY, narrower);

    await expect(page.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    expect(storage.get(KEY)).toBe(narrower);
    await refusal;
    await expectRefusalStays(page, storage, clock, storage.get(KEY));
  });
});

const staged = (value: string, pendingGrant: object) =>
  JSON.stringify({ ...(JSON.parse(value) as object), pendingGrant });
const COPIES = [
  ["the older choice", (older: string) => older],
  [
    "a restore of the older choice",
    (older: string) =>
      staged(older, { kind: "restore", transitionId: "transition-start" }),
  ],
] as const;

describe("a choice another tab's load overlaps", () => {
  const accepted = async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const page = tab("page", storage, clock);
    await page.client.initialize();
    await page.client.acceptAll();
    const older = storage.get(KEY) ?? "";
    clock.now += 1_000;
    return { clock, older, page, storage };
  };
  const expectOnlyAnalytics = async (
    storage: Map<string, string>,
    clock: { now: number },
    client: Client,
  ) => {
    expect(client.getSnapshot()).toMatchObject({
      lastPersistenceStatus: "confirmed",
      runtime: { permittedPurposeIds: ["analytics"] },
    });
    const next = tab("next", storage, clock);
    await next.client.initialize();
    expect(next.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  };

  it("is saved over a restore that load has staged", async () => {
    const { clock, older, page, storage } = await accepted();
    storage.set(KEY, COPIES[1][1](older));

    await expect(
      page.client.savePreferences(["analytics"]),
    ).resolves.toMatchObject({ outcome: "committed" });
    await expectOnlyAnalytics(storage, clock, page.client);
  });

  it.each(COPIES)(
    "is stored when %s lands on it during its broadcast",
    async (_name, copy) => {
      const { clock, older, page, storage } = await accepted();
      const release = page.hold("broadcast");
      const saved = page.client.savePreferences(["analytics"]);
      await wait(20);
      storage.set(KEY, copy(older));
      await expect(page.client.adoptStoredDecision()).resolves.toBe(
        "unchanged",
      );
      release();

      await expect(saved).resolves.toMatchObject({ outcome: "committed" });
      await expectOnlyAnalytics(storage, clock, page.client);
    },
  );

  it("does not replace a refusal stored during its broadcast", async () => {
    const { clock, page, storage } = await accepted();
    const other = tab("other", storage, clock);
    await other.client.initialize();
    const release = page.hold("broadcast");
    const saved = page.client.savePreferences(["analytics"]);
    await wait(20);
    await other.client.rejectAll();
    const refused = storage.get(KEY);
    await expect(page.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    release();

    await expect(saved).resolves.toMatchObject({ outcome: "invalidated" });
    expect(storage.get(KEY)).toBe(refused);
  });

  it("is stored when that load finishes just as the choice is activated", async () => {
    const { clock, older, page, storage } = await accepted();
    const release = page.hold("broadcast");
    const saved = page.client.savePreferences(["analytics"]);
    await wait(20);
    storage.set(KEY, COPIES[1][1](older));
    page.disk.beforeWrite = () => {
      page.disk.beforeWrite = () => undefined;
      storage.set(KEY, older);
    };
    release();

    await expect(saved).resolves.toMatchObject({ outcome: "committed" });
    await expectOnlyAnalytics(storage, clock, page.client);
  });

  it.each([
    ["staged", 1],
    ["activated", 2],
  ] as const)(
    "is stored when that load overwrites it right after it is %s",
    async (_name, write) => {
      const { clock, older, page, storage } = await accepted();
      let writes = 0;
      page.disk.afterWrite = () => {
        writes += 1;
        if (writes === write) storage.set(KEY, COPIES[1][1](older));
      };

      await expect(
        page.client.savePreferences(["analytics"]),
      ).resolves.toMatchObject({ outcome: "committed" });
      await expectOnlyAnalytics(storage, clock, page.client);
    },
  );

  it("leaves no older choice to restore when the store then fails", async () => {
    const { clock, older, page, storage } = await accepted();
    let writes = 0;
    page.disk.afterWrite = () => {
      writes += 1;
      if (writes > 1) return;
      storage.set(KEY, older);
      // The read back finds the older choice; the read after it fails.
      page.disk.reads = wait(5).then(() => {
        page.disk.reads = Promise.reject(new Error("unavailable"));
        page.disk.reads.catch(() => undefined);
      });
    };

    await page.client.savePreferences(["analytics"]);
    const next = tab("next", storage, clock);
    await next.client.initialize();
    expect(next.client.getSnapshot().runtime.permittedPurposeIds).not.toContain(
      "marketing",
    );
  });

  it("leaves no older choice to restore when loads keep overwriting it", async () => {
    const { clock, older, page, storage } = await accepted();
    let writes = 0;
    page.disk.beforeWrite = () => {
      writes += 1;
      if (writes > 1 && writes < 4)
        storage.set(KEY, COPIES[writes === 2 ? 1 : 0][1](older));
    };
    page.disk.afterWrite = () => {
      if (writes === 1) storage.set(KEY, older);
    };

    await page.client.savePreferences(["analytics"]);
    const next = tab("next", storage, clock);
    await next.client.initialize();
    expect(next.client.getSnapshot().runtime.permittedPurposeIds).not.toContain(
      "marketing",
    );
  });

  it("counts as known to a look made while it is activated", async () => {
    const { page } = await accepted();
    const release = page.hold("broadcast");
    const saved = page.client.savePreferences(["analytics"]);
    await wait(20);
    let look: Promise<unknown> = Promise.resolve();
    page.disk.afterWrite = () => {
      page.disk.reads = wait(50) as Promise<void>;
      look = wait(10).then(() => page.client.adoptStoredDecision());
    };
    release();

    await expect(saved).resolves.toMatchObject({ outcome: "committed" });
    await expect(look).resolves.toBe("unchanged");
  });

  it("counts as known to a slow look that ends after it is stored", async () => {
    const { page } = await accepted();
    const release = page.hold("broadcast");
    const saved = page.client.savePreferences(["analytics"]);
    await wait(20);
    page.disk.reads = wait(50) as Promise<void>;
    const look = page.client.adoptStoredDecision();
    await wait(10);
    release();

    await expect(saved).resolves.toMatchObject({ outcome: "committed" });
    await expect(look).resolves.toBe("unchanged");
  });

  it("does not count as settled to a look after it failed", async () => {
    const { older, page, storage } = await accepted();
    page.disk.full = true;
    await expect(
      page.client.savePreferences(["analytics"]),
    ).resolves.toMatchObject({ outcome: "pending" });
    storage.set(KEY, older);

    await expect(page.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
  });

  it("does not make a look wait for a read when it adds a purpose", async () => {
    const storage = new Map<string, string>();
    const page = tab("page", storage, { now: 1_700_000_000_000 });
    await page.client.initialize();
    await page.client.savePreferences(["analytics"]);
    page.hold("broadcast");
    void page.client.acceptAll();
    await wait(20);
    page.disk.reads = new Promise(() => undefined);

    await expect(
      Promise.race([page.client.adoptStoredDecision(), wait(300)]),
    ).resolves.toBe("unavailable");
  });

  it("is taken back at once when its activation is uncertain", async () => {
    const page = tab("page", new Map(), { now: 1_700_000_000_000 });
    await page.client.initialize();
    const release = page.hold("broadcast");
    void page.client.acceptAll();
    await wait(20);
    page.disk.unsure = true;
    page.disk.afterWrite = () => {
      page.disk.reads = new Promise(() => undefined);
    };
    release();
    await wait(50);

    expect(page.announced.at(-1)).toEqual([]);
  });

  it("ends when loads keep staging the older choice", async () => {
    const { older, page, storage } = await accepted();
    let writes = 0;
    page.disk.beforeWrite = () => {
      writes += 1;
      if (writes > 50) return;
      const transitionId = `transition-start-${String(writes)}`;
      storage.set(KEY, staged(older, { kind: "restore", transitionId }));
    };

    await page.client.savePreferences(["analytics"]);
    expect(writes).toBeLessThan(10);
  });

  it("is stored while a look at the store takes long", async () => {
    const { clock, page, storage } = await accepted();
    const release = page.hold("broadcast");
    const saved = page.client.savePreferences(["analytics"]);
    await wait(20);
    page.disk.reads = new Promise(() => undefined);
    void page.client.adoptStoredDecision();
    await wait(20);
    release();

    await expect(
      Promise.race([saved, wait(500).then(() => "still waiting")]),
    ).resolves.toMatchObject({ outcome: "committed" });
    await expectOnlyAnalytics(storage, clock, page.client);
  });

  it("ends as not saved when the store refuses every write", async () => {
    const { older, page, storage } = await accepted();
    storage.set(KEY, COPIES[1][1](older));
    page.disk.taken = true;

    await expect(
      page.client.savePreferences(["analytics"]),
    ).resolves.toMatchObject({ outcome: "pending" });
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  });

  it("does not add a purpose over a restore another load has staged", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const page = tab("page", storage, clock);
    await page.client.initialize();
    await page.client.savePreferences(["analytics"]);
    const restoring = COPIES[1][1](storage.get(KEY) ?? "");
    clock.now += 1_000;
    storage.set(KEY, restoring);

    await expect(page.client.acceptAll()).resolves.toMatchObject({
      outcome: "pending",
    });
    expect(storage.get(KEY)).toBe(restoring);
  });

  it("does not replace a choice another tab is saving", async () => {
    const { clock, page, storage } = await accepted();
    const other = tab("other", storage, clock);
    await other.client.initialize();
    other.hold("broadcast");
    void other.client.savePreferences(["marketing"]);
    await wait(20);
    const theirs = storage.get(KEY);

    await expect(
      page.client.savePreferences(["analytics"]),
    ).resolves.toMatchObject({ outcome: "pending" });
    expect(storage.get(KEY)).toBe(theirs);
  });
});

describe("a page whose own choice is not settled", () => {
  it("does not put a wider choice back after a save that failed", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const page = tab("page", storage, clock);
    await page.client.initialize();
    await page.client.savePreferences(["analytics"]);
    const older = storage.get(KEY) ?? "";
    clock.now += 1_000;
    await page.client.acceptAll();
    clock.now += 1_000;
    page.disk.full = true;
    await page.client.savePreferences(["marketing"]);
    page.disk.full = false;
    storage.set(KEY, older);

    await expect(page.client.adoptStoredDecision()).resolves.toBe(
      "unavailable",
    );
    expect(storage.get(KEY)).toBe(older);
  });

  it("does not put back a grant it is still taking over", async () => {
    const storage = new Map<string, string>();
    const clock = { now: 1_700_000_000_000 };
    const page = tab("page", storage, clock);
    await page.client.initialize();
    await page.client.rejectAll();
    const refused = storage.get(KEY) ?? "";
    const other = tab("other", storage, clock);
    await other.client.initialize();
    clock.now += 1_000;
    await other.client.savePreferences(["marketing"]);
    await other.client.acceptAll();
    const release = page.hold("broadcast");
    await expect(page.client.adoptStoredDecision()).resolves.toBe("adopted");
    // A tab that still reads the refusal saves a narrower choice in that tick.
    const elsewhere = new Map([[KEY, refused]]);
    const stale = tab("stale", elsewhere, clock);
    await stale.client.initialize();
    await stale.client.savePreferences(["analytics"]);
    const narrower = elsewhere.get(KEY) ?? "";
    storage.set(KEY, narrower);

    await page.client.adoptStoredDecision();
    expect(storage.get(KEY)).toBe(narrower);
    release();
    await wait(50);
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).not.toContain(
      "marketing",
    );
  });
});

describe("a later choice that builds on an older copy", () => {
  // Another tab that still reads the old decision saves a choice of its own.
  // It has the refusal's revision or an older one, but the visitor made it last.
  it.each([
    ["the refusal's own revision", 1, 1_000],
    // Some browsers round the clock, so both choices can get the same time.
    ["the refusal's own revision and time", 1, 0],
    ["an older revision", 2, 1_000],
    ["a much older revision, one tick later", 3, 1],
  ] as const)(
    "is taken over when it has %s",
    async (_name, refusals, later) => {
      const storage = new Map<string, string>();
      const clock = { now: 1_700_000_000_000 };
      const page = tab("page", storage, clock);
      await page.client.initialize();
      await page.client.acceptAll();
      const old = storage.get(KEY) ?? "";
      clock.now += 1_000;
      if (refusals > 1) await page.client.savePreferences(["marketing"]);
      if (refusals > 2) await page.client.savePreferences(["analytics"]);
      clock.now += 1_000;
      await page.client.rejectAll();
      const elsewhere = new Map([[KEY, old]]);
      const other = tab("other", elsewhere, clock);
      await other.client.initialize();
      clock.now += later;
      await other.client.savePreferences(["analytics"]);
      const chosen = elsewhere.get(KEY) ?? "";
      storage.set(KEY, chosen);

      await expect(page.client.adoptStoredDecision()).resolves.toBe("adopted");
      await wait(20);
      expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
        "analytics",
      ]);
      expect(storage.get(KEY)).toBe(chosen);
    },
  );
});
