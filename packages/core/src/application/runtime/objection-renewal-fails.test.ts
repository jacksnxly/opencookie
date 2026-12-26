import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// In a region a site lists as opt-out an empty store permits the default. A
// refusal stored there must outlive a later one that cannot be saved.

/** A browser's storage that can be full, and the pages that load over it. */
function browser(
  region: string,
  optOutPurposeIds = ["analytics"],
  purposeIds = ["analytics", "marketing"],
) {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: purposeIds.map((id) => ({ id })),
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
  const items = new Map<string, string>();
  const disk: {
    failed?: (() => void) | undefined;
    failures: number;
    full: boolean;
    now: number;
    read?: (() => void) | undefined;
    silent: boolean;
    written?: (() => void) | undefined;
  } = {
    failures: 0,
    full: false,
    now: 1_700_000_000_000,
    silent: false,
  };
  let generated = 0;
  const receipts: string[] = [];
  // A visitor can come back from elsewhere, and to a changed policy.
  const load = async (from: string | undefined = region, version = 1) => {
    const client = createOpenCookie({
      broadcast: () => Promise.resolve(),
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => disk.now,
      policySnapshot: createPolicySnapshot({
        catalogueRevision: "catalogue-1",
        policy,
        policyVersion: `policy-${String(version)}`,
      }),
      receipt: ({ method, persistenceStatus }) => {
        receipts.push(`${method} ${persistenceStatus}`);
        return Promise.resolve();
      },
      reconcile: () => Promise.resolve(),
      regionProfile: {
        optOutPurposeIds,
        optOutRegions: ["US"],
        region: from,
      },
      resourcePolicy,
      store: createLocalStorageDecisionStore({
        key: "opencookie.consent",
        schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
        storage: {
          getItem: (key) => {
            disk.read?.();
            return items.get(key) ?? null;
          },
          removeItem: (key) => {
            items.delete(key);
          },
          setItem: (key, value) => {
            if (disk.full || disk.failures-- > 0) {
              disk.failed?.();
              throw new Error("quota exceeded");
            }
            items.set(key, value);
            disk.written?.();
            if (disk.silent) throw new Error("the answer was lost");
          },
        },
      }),
    });
    await client.initialize();
    return client;
  };
  const permitted = async () =>
    (await load()).getSnapshot().runtime.permittedPurposeIds;
  return { disk, items, load, permitted, receipts };
}

describe("a refusal that cannot be saved over a stored one", () => {
  it("leaves the stored objection in a listed opt-out region", async () => {
    const { disk, items, load, permitted } = browser("US-CA");
    await expect(permitted()).resolves.toEqual(["analytics"]);
    await (await load()).rejectAll();
    const stored = [...items];
    expect(stored).toHaveLength(1);

    disk.now += 5_000;
    disk.full = true;
    const client = await load();
    await expect(client.rejectAll()).resolves.toMatchObject({
      outcome: "degraded",
    });
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect([...items]).toEqual(stored);
    await expect(permitted()).resolves.toEqual([]);
  });

  it("leaves the stored refusal on a page outside the listed regions", async () => {
    for (const elsewhere of ["DE", undefined]) {
      for (const again of ["rejectAll", "withdrawConsent"] as const) {
        const { disk, items, load } = browser("US-CA");
        await (await load()).rejectAll();
        const stored = [...items];

        // The policy has changed, so the refusal is made and stored again.
        disk.now += 5_000;
        disk.full = true;
        const client = await load(elsewhere ?? "", 2);
        await client[again]();
        expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
        const name = `${String(elsewhere)} ${again}`;
        expect([...items], name).toEqual(stored);
        const home = await load("US-CA", 2);
        expect(home.getSnapshot().runtime.permittedPurposeIds, name).toEqual(
          [],
        );
      }
    }
  });

  it("leaves the stored refusal after an acceptance that could not be saved either", async () => {
    for (const again of ["rejectAll", "withdrawConsent"] as const) {
      const { disk, items, load } = browser("US-CA");
      await (await load()).rejectAll();
      const stored = [...items];

      disk.now += 5_000;
      disk.full = true;
      const client = await load("DE", 2);
      await expect(client.acceptAll()).resolves.toMatchObject({
        outcome: "pending",
      });
      await expect(client[again]()).resolves.toMatchObject({
        outcome: "degraded",
      });
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect([...items], again).toEqual(stored);
      const home = await load("US-CA", 2);
      expect(home.getSnapshot().runtime.permittedPurposeIds, again).toEqual([]);
    }
  });

  it("leaves an objection that was stored although its write reported a failure", async () => {
    const { disk, items, load, permitted } = browser("US-CA");
    disk.silent = true;
    const client = await load();
    await expect(client.rejectAll()).resolves.toMatchObject({
      outcome: "degraded",
    });
    expect(items.size).toBe(1);
    await expect(permitted()).resolves.toEqual([]);
  });

  it("is stored by a second one made before the first has failed", async () => {
    for (const region of ["US-CA", "DE"]) {
      const { disk, items, load, permitted } = browser(region);
      const client = await load();
      disk.failures = 1;
      const [first, second] = await Promise.all([
        client.rejectAll(),
        client.rejectAll(),
      ]);
      expect([first.outcome, second.outcome], region).toEqual([
        "degraded",
        "committed",
      ]);
      expect(items.size, region).toBe(1);
      await expect(permitted()).resolves.toEqual([]);
    }
  });

  it("leaves a stored partial objection that permits less than the default", async () => {
    for (const again of ["rejectAll", "withdrawConsent"] as const) {
      const { disk, items, load, permitted } = browser("US-CA", [
        "analytics",
        "marketing",
      ]);
      await (await load()).savePreferences(["marketing"]);
      const stored = [...items];

      disk.now += 5_000;
      disk.full = true;
      const client = await load();
      await expect(client[again]()).resolves.toMatchObject({
        outcome: "degraded",
      });
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect([...items], again).toEqual(stored);
      // A page confirms a stored grant with a write.
      disk.full = false;
      await expect(permitted()).resolves.toEqual(["marketing"]);
    }
  });

  it("still clears a stored choice that permits a purpose the default does not", async () => {
    for (const again of ["rejectAll", "withdrawConsent"] as const) {
      const { disk, items, load } = browser(
        "US-CA",
        ["analytics", "comfort"],
        ["analytics", "comfort", "marketing"],
      );
      await (await load()).savePreferences(["marketing"]);

      disk.now += 5_000;
      disk.full = true;
      const client = await load();
      await expect(client[again]()).resolves.toMatchObject({
        outcome: "degraded",
      });
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect(items.size, again).toBe(0);
    }
  });

  it("leaves a partial objection that the page load could not finish restoring", async () => {
    const both = ["analytics", "marketing"];
    const { disk, items, load, permitted } = browser("US-CA", both);
    await (await load()).savePreferences(["marketing"]);

    disk.now += 5_000;
    // A page load marks the stored choice first, and the storage fills up then.
    disk.written = () => {
      disk.full = true;
    };
    const client = await load();
    expect(items.get("opencookie.consent")).toContain("pendingGrant");
    await expect(client.rejectAll()).resolves.toMatchObject({
      outcome: "degraded",
    });
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(items.size).toBe(1);
    disk.written = undefined;
    disk.full = false;
    await expect(permitted()).resolves.toEqual(["marketing"]);
  });

  it("clears an acceptance that was staged over a stored refusal", async () => {
    for (const again of ["rejectAll", "withdrawConsent"] as const) {
      const { disk, items, load } = browser("US-CA");
      await (await load()).rejectAll();

      disk.now += 5_000;
      const client = await load();
      // The acceptance is staged with the refusal it replaces beside it, and
      // the storage fills up then.
      disk.written = () => {
        disk.full = true;
      };
      await expect(client.acceptAll()).resolves.toMatchObject({
        outcome: "pending",
      });
      expect(items.get("opencookie.consent"), again).toContain("pendingGrant");
      await expect(client[again]()).resolves.toMatchObject({
        outcome: "degraded",
      });
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect(items.size, again).toBe(0);

      disk.written = undefined;
      disk.full = false;
      const elsewhere = await load("DE");
      expect(
        elsewhere.getSnapshot().runtime.permittedPurposeIds,
        again,
      ).toEqual([]);
    }
  });

  it("is stored again when an older acceptance is back in the store", async () => {
    for (const region of ["US-CA", "DE"]) {
      for (const again of ["rejectAll", "withdrawConsent"] as const) {
        const { disk, items, load, permitted } = browser(region);
        const client = await load();
        await client.savePreferences(["marketing"]);
        await client.acceptAll();
        const accepted = [...items];
        disk.now += 1_000;
        await client[again]();
        await expect(permitted()).resolves.toEqual([]);

        // A tab that was loading writes back what it had read.
        for (const [key, value] of accepted) items.set(key, value);
        disk.now += 1_000;
        await client[again]();
        await expect(permitted(), `${region} ${again}`).resolves.toEqual([]);
      }
    }
  });

  it("leaves an acceptance made after two of them", async () => {
    for (const first of ["rejectAll", "withdrawConsent"] as const) {
      const { load, permitted } = browser("DE");
      await (await load()).savePreferences(["marketing"]);
      const client = await load();
      const results = await Promise.all([
        client[first](),
        client.rejectAll(),
        client.acceptAll(),
      ]);
      expect(results[2].outcome, first).toBe("committed");
      await expect(permitted(), first).resolves.toEqual([
        "analytics",
        "marketing",
      ]);
    }
  });

  it("lets a choice made behind it be stored", async () => {
    const { disk, load, permitted } = browser("US-CA");
    await (await load()).rejectAll();

    disk.now += 5_000;
    const client = await load();
    disk.failures = 1;
    const [refused, accepted] = await Promise.all([
      client.rejectAll(),
      client.acceptAll(),
    ]);
    expect([refused.outcome, accepted.outcome]).toEqual([
      "degraded",
      "committed",
    ]);
    await expect(permitted()).resolves.toEqual(["analytics", "marketing"]);
  });

  it("lets no choice behind it write over another tab's newer refusal", async () => {
    const { disk, items, load } = browser("US-CA");
    await (await load()).rejectAll();
    const old = [...items];
    disk.now += 5_000;
    await (await load()).rejectAll();
    const newer = [...items];
    expect(newer).not.toEqual(old);
    for (const [key, value] of old) items.set(key, value);

    const client = await load();
    disk.now += 5_000;
    disk.failures = 1;
    disk.failed = () => {
      for (const [key, value] of newer) items.set(key, value);
    };
    const [, accepted] = await Promise.all([
      client.rejectAll(),
      client.acceptAll(),
    ]);
    expect(accepted.outcome).toBe("pending");
    expect([...items]).toEqual(newer);
  });

  it("is stored by a withdrawal repeated after a failed one", async () => {
    for (const region of ["US-CA", "DE"]) {
      for (const together of [true, false]) {
        const { disk, items, load, permitted, receipts } = browser(region);
        await (await load()).savePreferences(["marketing"]);
        const client = await load();
        receipts.length = 0;
        disk.failures = 1;
        const first = client.withdrawConsent();
        if (!together) await first;
        const second = await client.withdrawConsent();
        expect(
          [(await first).outcome, second.outcome],
          `${region} ${String(together)}`,
        ).toEqual(["degraded", "committed"]);
        expect(receipts.at(-1)).toBe("withdrawal confirmed");
        expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
        expect(items.size).toBe(1);
        await expect(permitted()).resolves.toEqual([]);
      }
    }
  });

  it("never writes over a choice another tab stored right after it", async () => {
    // The other tab's choice, as that tab stores it over the refusal.
    const other = browser("US-CA", ["analytics", "marketing"]);
    await (await other.load()).rejectAll();
    other.disk.now += 1_000;
    await (await other.load()).savePreferences(["marketing"]);
    const later = [...other.items];

    const { disk, items, load } = browser("US-CA", ["analytics", "marketing"]);
    const client = await load();
    let writes = 0;
    disk.written = () => {
      writes += 1;
      if (writes === 1) for (const [key, value] of later) items.set(key, value);
    };
    await client.rejectAll();
    expect(writes).toBe(1);
    expect([...items]).toEqual(later);
  });

  it("is saved over an older acceptance another tab wrote over it", async () => {
    for (const region of ["US-CA", "DE"]) {
      const { disk, items, load, permitted } = browser(region);
      await (await load()).savePreferences(["marketing"]);
      const client = await load();
      const before = [...items];
      disk.now += 1_000;
      await (await load()).acceptAll();
      const accepted = [...items];
      for (const [key, value] of before) items.set(key, value);

      disk.now += 60_000;
      disk.written = () => {
        disk.written = undefined;
        for (const [key, value] of accepted) items.set(key, value);
      };
      await expect(client.rejectAll(), region).resolves.toMatchObject({
        outcome: "committed",
      });
      await expect(permitted(), region).resolves.toEqual([]);
    }
  });

  it("is saved over an acceptance made between a failed withdrawal and its repeat", async () => {
    for (const region of ["US-CA", "DE"]) {
      const { disk, items, load, permitted } = browser(region);
      await (await load()).savePreferences(["marketing"]);
      const client = await load();
      const before = [...items];
      disk.now += 2_000;
      await (await load()).acceptAll();
      const accepted = [...items];
      disk.now -= 1_000;
      for (const [key, value] of before) items.set(key, value);
      disk.failures = 1;
      await client.withdrawConsent();

      disk.now += 60_000;
      disk.written = () => {
        disk.written = undefined;
        for (const [key, value] of accepted) items.set(key, value);
      };
      await expect(client.withdrawConsent(), region).resolves.toMatchObject({
        outcome: "committed",
      });
      await expect(permitted(), region).resolves.toEqual([]);
    }
  });

  it("is saved when the store cannot confirm it at once", async () => {
    for (const region of ["US-CA", "DE"]) {
      const { disk, items, load, permitted } = browser(region);
      const client = await load();
      disk.written = () => {
        disk.written = undefined;
        disk.read = () => {
          disk.read = undefined;
          throw new Error("read failed");
        };
      };
      await expect(client.rejectAll(), region).resolves.toMatchObject({
        outcome: "committed",
      });
      expect(items.size, region).toBe(1);
      await expect(permitted(), region).resolves.toEqual([]);
    }
  });

  it("never looks saved in a store that drops every write", async () => {
    for (const region of ["US-CA", "DE"]) {
      const { disk, items, load } = browser(region);
      const client = await load();
      disk.written = () => {
        items.clear();
      };
      await expect(client.rejectAll(), region).resolves.toMatchObject({
        diagnostics: [{ code: "denial-readback-mismatch" }],
        outcome: "degraded",
      });
      expect(client.getSnapshot()).toMatchObject({
        lastPersistenceStatus: "failed",
        runtime: { permittedPurposeIds: [] },
      });
    }
  });

  it("is saved over an acceptance still on its way when one read fails", async () => {
    for (const region of ["US-CA", "DE"]) {
      const { disk, load, permitted } = browser(region);
      const client = await load();
      disk.read = () => {
        disk.read = undefined;
        throw new Error("read failed");
      };
      const accepted = client.acceptAll();
      await expect(client.rejectAll(), region).resolves.toMatchObject({
        outcome: "committed",
      });
      await accepted;
      await expect(permitted(), region).resolves.toEqual([]);
    }
  });

  it("is saved again over an older acceptance when it repeats a stored one", async () => {
    const lost: string[] = [];
    for (const region of ["US-CA", "DE"]) {
      for (const again of ["rejectAll", "withdrawConsent"] as const) {
        // How far the acceptance has come, and which read fails after that. At
        // zero another tab's older acceptance lands over the refusal instead.
        for (const steps of [8, 12]) {
          for (const failing of [0, 2]) {
            const { disk, items, load, permitted } = browser(region);
            await (await load()).rejectAll();
            const refused = [...items];
            disk.now += 1_000;
            await (await load()).acceptAll();
            const older = [...items];
            for (const [key, value] of refused) items.set(key, value);

            const client = await load();
            disk.now += 1_000;
            const accepting = client.acceptAll();
            for (let step = 0; step < steps; step += 1) await Promise.resolve();
            disk.now += 1_000;
            let reads = 0;
            if (failing) {
              disk.read = () => {
                reads += 1;
                if (reads === failing) throw new Error("read failed");
              };
            } else {
              disk.written = () => {
                disk.written = undefined;
                for (const [key, value] of older) items.set(key, value);
              };
            }
            await Promise.all([accepting, client[again]()]);
            disk.read = undefined;
            disk.written = undefined;
            if ((await permitted()).length) {
              lost.push([region, again, steps, failing].join(" "));
            }
          }
        }
      }
    }
    expect(lost).toEqual([]);
  });

  it("does not look failed once it is found stored", async () => {
    for (const again of ["rejectAll", "withdrawConsent"] as const) {
      const { disk, load } = browser("US-CA");
      await (await load()).acceptAll();
      const client = await load();
      disk.now += 5_000;
      disk.silent = true;
      await client[again]();
      expect(client.getSnapshot().lastPersistenceStatus).toBe("failed");
      disk.silent = false;
      await expect(client[again](), again).resolves.toMatchObject({
        outcome: "unchanged",
      });
      expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
    }
  });

  it("is not taken for stored because another decision has its revision", async () => {
    const { disk, items, load, permitted } = browser("US-CA");
    await (await load()).acceptAll();
    disk.now += 5_000;
    await (await load()).rejectAll();
    const client = await load();
    items.clear();
    disk.now += 5_000;
    await (await load()).acceptAll();

    disk.now += 5_000;
    disk.failures = 1;
    const [, second] = await Promise.all([
      client.rejectAll(),
      client.rejectAll(),
    ]);
    expect(second.outcome).toBe("committed");
    await expect(permitted()).resolves.toEqual([]);
  });

  it("still clears a stored acceptance it cannot replace", async () => {
    for (const region of ["US-CA", "DE"]) {
      const { disk, items, load } = browser(region);
      await (await load()).acceptAll();
      expect(items.size).toBe(1);

      disk.now += 5_000;
      disk.full = true;
      const client = await load();
      await expect(client.rejectAll()).resolves.toMatchObject({
        outcome: "degraded",
      });
      expect(items.size, region).toBe(0);
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    }
  });
});
