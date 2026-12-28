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
  restricted: readonly string[] = [],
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
  const received: unknown[] = [];
  // A visitor can come back from elsewhere, and to a changed policy.
  const load = async (
    from: string | undefined = region,
    version = 1,
    signals = restricted,
  ) => {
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
      ...(signals.length
        ? {
            privacyRestrictions: {
              purposeIds: signals,
              resourceIds: [],
              serviceIds: [],
              source: "gpc" as const,
            },
          }
        : {}),
      receipt: (receipt) => {
        receipts.push(`${receipt.method} ${receipt.persistenceStatus}`);
        received.push(receipt);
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
  return { disk, items, load, permitted, received, receipts };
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

  // Choices that deny the default, a part of it, or none of it.
  const ids = ["analytics", "comfort", "marketing"];
  const both = ["analytics", "marketing"];
  const listed = [["analytics"], both];

  it.each(["rejectAll", "withdrawConsent"] as const)(
    "never brings back a purpose that the stored choice denied (%s)",
    async (again) => {
      for (const optOut of listed) {
        for (const choice of [[], ["comfort"], ["marketing"], both]) {
          const { disk, load, permitted } = browser("US-CA", optOut, ids);
          await (await load()).savePreferences(choice);
          disk.now += 5_000;
          const client = await load();
          disk.full = true;
          await client[again]();
          const name = `${again}: ${String(optOut)} / ${String(choice)}`;
          expect(
            client.getSnapshot().runtime.permittedPurposeIds,
            name,
          ).toEqual([]);
          disk.full = false;
          const next = await permitted();
          expect(
            next.filter((id) => !choice.includes(id)),
            name,
          ).toEqual([]);
        }
      }
    },
  );

  it.each(["rejectAll", "withdrawConsent"] as const)(
    "never brings back a purpose that a choice still being saved denied (%s)",
    async (again) => {
      for (const optOut of listed) {
        for (const first of [undefined, []]) {
          for (const choice of first ? [["marketing"]] : [["comfort"], both]) {
            const { disk, items, load, permitted } = browser(
              "US-CA",
              optOut,
              ids,
            );
            if (first) await (await load()).savePreferences(first);
            disk.now += 5_000;
            const client = await load();
            // The choice is staged, and the storage fills up then.
            disk.written = () => {
              disk.full = true;
            };
            await client.savePreferences(choice);
            expect(items.get("opencookie.consent")).toContain("pendingGrant");
            await client[again]();
            const name = `${again}: ${String(optOut)} / ${String(first)} / ${String(choice)}`;
            expect(
              client.getSnapshot().runtime.permittedPurposeIds,
              name,
            ).toEqual([]);
            disk.written = undefined;
            disk.full = false;
            const next = await permitted();
            expect(
              next.filter((id) => !choice.includes(id)),
              name,
            ).toEqual([]);
            // The page can still save the next choice over what it left there.
            disk.now += 5_000;
            const later = await client.savePreferences(["comfort"]);
            expect(later, name).toMatchObject({ outcome: "committed" });
            await expect(permitted(), name).resolves.toEqual(["comfort"]);
          }
        }
      }
    },
  );

  // The other tab's choice is stored, or the storage fills up while it is being
  // saved. The refusing tab has seen it or not, holds an older choice of its own
  // or none, or could not read the store when it started.
  it.each(
    (["rejectAll", "withdrawConsent"] as const).flatMap((again) =>
      (["nothing", "a choice", "no answer"] as const).map(
        (start) => [again, start] as const,
      ),
    ),
  )(
    "never takes over in the refusing tab a choice from before the refusal (%s, started with %s)",
    async (again, start) => {
      const wrong: string[] = [];
      for (const [refusals, staged, seen, passed] of [
        [1, false, false, 5_000],
        [1, true, true, 5_000],
        [2, true, false, 0],
      ] as const) {
        for (const choice of [["marketing"]]) {
          const { disk, items, load } = browser(
            "US-CA",
            ["analytics", "comfort"],
            ids,
          );
          if (start === "a choice") {
            await (await load()).savePreferences(["analytics"]);
          }
          if (start === "no answer") {
            disk.read = () => {
              throw new Error("the storage does not answer");
            };
          }
          const client = await load();
          disk.read = undefined;
          // What the tab holds is gone from the store, so the next choice there
          // is a new record.
          items.clear();
          const other = await load();
          disk.now += 5_000;
          if (staged) {
            disk.written = () => {
              disk.full = true;
            };
          }
          await other.savePreferences(choice);
          if (seen) await client.adoptStoredDecision();
          disk.now += passed;
          disk.full = true;
          for (let count = 0; count < refusals; count += 1) {
            await client[again]();
          }
          disk.written = undefined;
          disk.full = false;
          const name = `${String(refusals)} ${String(staged)} ${String(seen)} ${String(passed)}: ${String(choice)}`;
          const look = async () => {
            await client.adoptStoredDecision();
            await client.refresh();
            // What a taken over choice permits waits for its signal.
            for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
            return client.getSnapshot().runtime.permittedPurposeIds;
          };
          // Before and after another page finishes saving what is still stored.
          for (const finish of [false, true]) {
            if (finish) await load();
            const stored = [...items];
            const permitted = await look();
            // Writing back would undo what the other page finished, and it would
            // finish it again, without end.
            if (String([...items]) !== String(stored)) {
              wrong.push(`${name} -> wrote ${String([...items])}`);
            }
            if (permitted.length) {
              wrong.push(`${name} -> ${String(permitted)}`);
            }
          }
          const next = (await load()).getSnapshot().runtime;
          if (next.permittedPurposeIds.some((id) => !choice.includes(id))) {
            wrong.push(`${name} -> next ${String(next.permittedPurposeIds)}`);
          }
          // A choice made after the refusal is taken over.
          disk.now += 5_000;
          const later =
            String(choice) === "marketing" ? "comfort" : "marketing";
          await (await load()).savePreferences([later]);
          const taken = String(await look());
          if (taken !== later) wrong.push(`${name} -> later ${taken}`);
        }
      }
      expect(wrong).toEqual([]);
    },
  );

  it("never brings back a purpose that a choice and the one before it denied", async () => {
    const wrong: string[] = [];
    // The choice fails right after the stored one, or after a refusal that
    // could not be saved either.
    for (const [optOut, stored, choice, refused] of [
      [["analytics"], ["comfort"], ["marketing"], false],
      [both, ["marketing"], ["comfort"], false],
      [both, ["comfort"], ["analytics"], true],
      [both, [], ["analytics"], true],
    ] as const) {
      const { disk, load, permitted } = browser("US-CA", [...optOut], ids);
      await (await load()).savePreferences(stored);
      disk.now += 5_000;
      const client = await load();
      disk.full = true;
      if (refused) await client.rejectAll();
      await client.savePreferences(choice);
      const name = `${String(optOut)} / ${String(stored)} / ${String(choice)}`;
      // The page permits none of it, also once it has read the store again.
      for (const again of [false, true]) {
        if (again) {
          disk.full = false;
          await client.adoptStoredDecision();
          await client.refresh();
          for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
        }
        const page = client.getSnapshot().runtime.permittedPurposeIds;
        if (page.length) wrong.push(`${name} -> page ${String(page)}`);
      }
      const next = String(await permitted());
      if (next !== String(stored)) wrong.push(`${name} -> next ${next}`);
    }
    expect(wrong).toEqual([]);
  });

  // Three choices in a row. The first is stored and still under way, the wider
  // second cannot be saved, and the third is made at a step of that failure and
  // cannot be saved either.
  const threeInARow = async (
    second: readonly string[] | undefined,
    third: readonly string[] | undefined,
    step: number,
  ) => {
    const { disk, items, load, permitted } = browser(
      "US-CA",
      ["analytics"],
      ["analytics", "comfort", "marketing"],
    );
    const client = await load();
    const choose = (granted: readonly string[] | undefined) =>
      granted ? client.savePreferences(granted) : client.acceptAll();
    const made: Promise<unknown>[] = [];
    let steps = -1;
    const next = () => {
      if (steps++ === step) made.push(choose(third));
    };
    disk.written = () => {
      disk.written = undefined;
      disk.full = true;
      disk.failed = () => {
        if (steps < 0) steps = 0;
        next();
      };
      disk.read = () => {
        if (steps >= 0) next();
      };
      made.push(choose(second));
    };
    await client.savePreferences(["marketing"]);
    await made[0];
    disk.failed = undefined;
    disk.read = undefined;
    await made[1];
    expect(made).toHaveLength(2);
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    disk.full = false;
    return { next: await permitted(), stored: items.size };
  };

  it("never brings back a purpose that the choice waiting behind a failed one denied too", async () => {
    // Step 0 is the failing write, the others are the reads that follow it, up
    // to the last one before the store is cleared.
    for (const second of [undefined, ["analytics", "marketing"]]) {
      for (let step = 0; step < 7; step += 1) {
        await expect(
          threeInARow(second, ["comfort"], step),
          `${String(second)} ${String(step)}`,
        ).resolves.toEqual({ next: ["marketing"], stored: 1 });
      }
    }
  });

  it("does not count a rejected call as the last choice", async () => {
    // The page asks for a purpose the policy does not have. The second choice
    // is still the last one, and it allows what the first one denied.
    for (const unknown of [["unknown"], ["comfort", "unknown"]]) {
      await expect(
        threeInARow(undefined, unknown, 6),
        String(unknown),
      ).resolves.toEqual({ next: ["analytics"], stored: 0 });
    }
  });

  it("clears what only the first of three choices denied", async () => {
    for (const third of [undefined, ["analytics"]]) {
      await expect(
        threeInARow(undefined, third, 6),
        String(third),
      ).resolves.toEqual({ next: ["analytics"], stored: 0 });
    }
  });

  it("goes by the last choice, not by an older one that had to wait", async () => {
    // The second refusal waits for the first one's write and is looked at again
    // only after the visitor has allowed everything.
    for (const first of ["rejectAll", "withdrawConsent"] as const) {
      const { disk, items, load, permitted } = browser("US-CA");
      const client = await load();
      let writes = 0;
      disk.written = () => {
        writes += 1;
        if (writes === 2) disk.full = true;
      };
      const results = await Promise.all([
        client[first](),
        client.rejectAll(),
        client.savePreferences(["marketing"]),
        client.savePreferences(["analytics", "marketing"]),
      ]);
      expect(writes, first).toBe(2);
      expect(results.at(-1), first).toMatchObject({ outcome: "pending" });
      expect(items.size, first).toBe(0);
      disk.full = false;
      await expect(permitted(), first).resolves.toEqual(["analytics"]);
    }
  });

  it("leaves a choice whose saving got no answer when the default permits more", async () => {
    const { disk, load, permitted } = browser("US-CA", both, ids);
    const client = await load();
    disk.silent = true;
    await expect(client.savePreferences(["marketing"])).resolves.toMatchObject({
      outcome: "pending",
    });
    disk.silent = false;
    await expect(permitted()).resolves.toEqual(["marketing"]);
  });

  it("leaves a choice over an accepted one when it cannot be read back at once", async () => {
    for (const optOut of listed) {
      const { disk, items, load, permitted } = browser("US-CA", optOut, ids);
      await (await load()).acceptAll();
      disk.now += 5_000;
      const client = await load();
      // The choice lands. The next read fails, and nothing is written after it.
      disk.written = () => {
        disk.written = undefined;
        disk.full = true;
        disk.read = () => {
          disk.read = undefined;
          throw new Error("the storage does not answer");
        };
      };
      await client.savePreferences(["marketing"]);
      const name = String(optOut);
      expect(disk.read, name).toBeUndefined();
      expect(items.size, name).toBe(1);
      disk.full = false;
      await expect(permitted(), name).resolves.toEqual(["marketing"]);
    }
  });

  it("leaves a choice whose last step got no answer when the default permits more", async () => {
    const { disk, load, permitted } = browser("US-CA", both, ids);
    const client = await load();
    let writes = 0;
    // The second write finishes the choice. It lands, but its answer is lost,
    // and nothing can be written after it.
    disk.written = () => {
      writes += 1;
      disk.silent = writes === 2;
      disk.full = disk.silent;
    };
    const saved = await client.savePreferences(["marketing"]);
    expect(saved.outcome).toBe("pending");
    expect(writes).toBe(2);
    disk.written = undefined;
    disk.silent = false;
    disk.full = false;
    await expect(permitted()).resolves.toEqual(["marketing"]);
  });

  it("reports that another tab changed what a failed choice had to clear", async () => {
    const { disk, items, load } = browser("DE", undefined, ids);
    await (await load()).savePreferences(["comfort"]);
    const before = [...items];
    disk.now += 5_000;
    const client = await load();
    await (await load()).savePreferences(["comfort", "marketing"]);
    const after = [...items];
    items.clear();
    for (const [key, value] of before) items.set(key, value);
    // The other tab's choice lands while this one fails.
    disk.failed = () => {
      disk.failed = undefined;
      for (const [key, value] of after) items.set(key, value);
    };
    disk.full = true;
    await expect(client.savePreferences(["analytics"])).resolves.toMatchObject({
      diagnostics: [
        { code: "grant-write-failed" },
        { code: "grant-clear-conflict" },
      ],
      outcome: "pending",
    });
    expect([...items]).toEqual(after);
  });

  it("weighs a privacy signal when a choice cannot be saved", async () => {
    // The signal takes analytics from the default. What the stored choice
    // allows is all that is left of it, so it stays for a page without one.
    const signal = ["analytics"];
    const { disk, load } = browser("US-CA", both, ids, signal);
    await (await load()).savePreferences(["marketing"]);
    disk.now += 5_000;
    const client = await load();
    disk.full = true;
    await client.savePreferences(["comfort"]);
    disk.full = false;
    const next = await load("US-CA", 1, []);
    expect(next.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "marketing",
    ]);
  });

  it("clears a choice that denied only what the failed one allows", async () => {
    const { disk, items, load, permitted } = browser("US-CA", undefined, ids);
    await (await load()).savePreferences(["comfort"]);
    disk.now += 5_000;
    const client = await load();
    disk.full = true;
    await client.savePreferences(["analytics"]);
    expect([...items]).toEqual([]);
    await expect(permitted()).resolves.toEqual(["analytics"]);
  });

  it("does not bring back in its tab what a choice that was not saved denied", async () => {
    const { disk, items, load } = browser("US-CA", both, ids);
    const client = await load();
    const other = await load();
    // The other tab's choice is staged, and the storage fills up then.
    disk.written = () => {
      disk.full = true;
    };
    await other.savePreferences(["comfort"]);
    disk.now += 5_000;
    await client.savePreferences(["marketing"]);
    disk.written = undefined;
    disk.full = false;
    // Another page finishes saving the older choice.
    await load();
    expect(items.get("opencookie.consent")).not.toContain("pendingGrant");
    await client.adoptStoredDecision();
    await client.refresh();
    for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  it("weighs a privacy signal when a refusal cannot be saved", async () => {
    // The signal takes analytics from the region's default. What is stored is
    // cleared only when no page permits more without it, or when it permits
    // more itself than an empty store does while the signal is on.
    const cases: [string[], string[], string[], string[]][] = [
      [["analytics"], ["comfort"], [], ["analytics"]],
      [["analytics"], [], [], []],
      [both, ["marketing"], ["marketing"], ["marketing"]],
      [both, ["comfort"], ["comfort"], ["comfort"]],
      [both, ["comfort", "marketing"], ["marketing"], both],
      [both, both, ["marketing"], both],
    ];
    for (const [optOut, choice, signaled, plain] of cases) {
      const { disk, load } = browser("US-CA", optOut, ids);
      const permitted = async (signals: readonly string[]) =>
        (await load("US-CA", 1, signals)).getSnapshot().runtime
          .permittedPurposeIds;
      await (await load("US-CA", 1, ["analytics"])).savePreferences(choice);
      disk.now += 5_000;
      const client = await load("US-CA", 1, ["analytics"]);
      disk.full = true;
      await client.rejectAll();
      disk.full = false;
      const name = `${String(optOut)} / ${String(choice)}`;
      expect(await permitted(["analytics"]), name).toEqual(signaled);
      expect(await permitted([]), name).toEqual(plain);
    }
  });

  it("clears a choice that denies nothing of the default", async () => {
    // It would protect nothing here, and still permit purposes elsewhere.
    const { disk, load, permitted } = browser("US-CA", both, ids);
    await (await load()).savePreferences(both);
    disk.now += 5_000;
    const client = await load();
    disk.full = true;
    await client.rejectAll();
    disk.full = false;
    expect(await permitted()).toEqual(both);
    expect(
      (await load("DE")).getSnapshot().runtime.permittedPurposeIds,
    ).toEqual([]);
  });

  it("puts back the choice made since, when an older one is written over it", async () => {
    const { disk, items, load, permitted } = browser(
      "US-CA",
      ["analytics"],
      ids,
    );
    const client = await load();
    disk.now += 5_000;
    await (await load()).savePreferences(["marketing"]);
    const older = [...items];
    disk.now += 5_000;
    disk.full = true;
    await client.rejectAll();
    disk.full = false;
    disk.now += 5_000;
    await expect(client.savePreferences(["comfort"])).resolves.toMatchObject({
      outcome: "committed",
    });
    // A slow tab writes back what the refusal had left there.
    for (const [key, value] of older) items.set(key, value);
    await client.adoptStoredDecision();
    await expect(permitted()).resolves.toEqual(["comfort"]);
  });

  it("leaves a stored refusal while an older choice is still being saved", async () => {
    // With the signal on, an empty store permits nothing. A later page without
    // it would permit the default.
    for (const signals of [[], ["analytics"]]) {
      for (const choice of [["comfort"]]) {
        for (const step of [2, 4, 8, 20]) {
          const { disk, load, permitted } = browser(
            "US-CA",
            ["analytics"],
            ids,
          );
          await (await load("US-CA", 1, signals)).rejectAll();
          disk.now += 5_000;
          const client = await load("US-CA", 1, signals);
          disk.full = true;
          const saving = client.savePreferences(choice);
          for (let turn = 0; turn < step; turn += 1) await Promise.resolve();
          await client.rejectAll();
          await saving;
          disk.full = false;
          await expect(
            permitted(),
            `${String(signals)} / ${String(choice)} / ${String(step)}`,
          ).resolves.toEqual([]);
        }
      }
    }
  });

  it("applies on the next page a choice that was still being saved", async () => {
    // It was refused, but an empty store would permit what it denied. So it
    // stays, and the next page finishes saving it and says so.
    const { disk, load, permitted, receipts } = browser("US-CA");
    const client = await load();
    disk.written = () => {
      disk.full = true;
    };
    await client.savePreferences(["marketing"]);
    disk.now += 5_000;
    await client.rejectAll();
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    disk.written = undefined;
    disk.full = false;
    await expect(permitted()).resolves.toEqual(["marketing"]);
    expect(receipts).toEqual(["reject-all failed", "granular confirmed"]);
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

  it("sends a receipt when a repeated withdrawal is saved over what another tab stored", async () => {
    // Another tab accepts again, or refuses, after a withdrawal here. A refusal
    // found there is that tab's decision, and its receipt went out there. The
    // withdrawal is saved over that choice, or the storage is full by then.
    for (const [theirs, full, expected] of [
      [["marketing"], false, ["withdrawal confirmed"]],
      [["marketing"], true, ["withdrawal failed"]],
      [[], false, []],
    ] as const) {
      const { disk, items, load, permitted, received, receipts } =
        browser("DE");
      const client = await load();
      await client.savePreferences(["marketing"]);
      await client.withdrawConsent();
      const withdrawn = [...items];
      disk.now += 1_000;
      const chosenAt = disk.now;
      const other = await load();
      await (theirs.length ? other.savePreferences(theirs) : other.rejectAll());
      const stored = [...items];
      expect(stored).not.toEqual(withdrawn);
      for (const [key, value] of withdrawn) items.set(key, value);
      receipts.length = 0;

      // An acceptance is staged here, and withdrawn. The other tab's choice lands
      // right after that withdrawal is written.
      disk.now += 5_000;
      const accepted = client.acceptAll();
      const waits = () => !!client.getSnapshot().pendingGrant;
      for (let turn = 0; turn < 60 && !waits(); turn += 1) {
        await Promise.resolve();
      }
      expect(waits()).toBe(true);
      disk.written = () => {
        disk.written = undefined;
        disk.full = full;
        for (const [key, value] of stored) items.set(key, value);
      };
      const result = await client.withdrawConsent();
      await accepted;
      disk.full = false;
      const name = `${String(theirs)} ${String(full)}`;
      expect(result.outcome, name).toBe(full ? "degraded" : "committed");
      expect(receipts, name).toEqual(expected);
      if (expected.length) {
        // The receipt names the new decision, not the withdrawal it repeats: a
        // withdrawal keeps the time of the choice it withdraws.
        expect(received.at(-1), name).toMatchObject({
          decidedAt: chosenAt,
          occurredAt: disk.now,
          revision: 4,
        });
      }
      await expect(permitted(), name).resolves.toEqual([]);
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
