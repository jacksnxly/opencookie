import { describe, expect, it } from "vitest";

import { CONSENT_RECORD_SCHEMA_VERSION } from "../../domain/consent-decisioning/consent-record.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { createLocalStorageDecisionStore } from "../../infrastructure/storage/local-storage-decision-store.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { createOpenCookie } from "./create-open-cookie.js";

// In a region a site lists as opt-out an empty store permits the default. A
// refusal stored there must outlive a later one that cannot be saved.

/** A browser's storage that can be full, and the pages that load over it. */
function browser(region: string) {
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
  const items = new Map<string, string>();
  const disk = {
    failures: 0,
    full: false,
    now: 1_700_000_000_000,
    silent: false,
  };
  let generated = 0;
  const load = async () => {
    const client = createOpenCookie({
      broadcast: () => Promise.resolve(),
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => disk.now,
      policySnapshot: createPolicySnapshot({
        catalogueRevision: "catalogue-1",
        policy,
        policyVersion: "policy-1",
      }),
      reconcile: () => Promise.resolve(),
      regionProfile: {
        optOutPurposeIds: ["analytics"],
        optOutRegions: ["US"],
        region,
      },
      resourcePolicy,
      store: createLocalStorageDecisionStore({
        key: "opencookie.consent",
        schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
        storage: {
          getItem: (key) => items.get(key) ?? null,
          removeItem: (key) => {
            items.delete(key);
          },
          setItem: (key, value) => {
            if (disk.full || disk.failures-- > 0)
              throw new Error("quota exceeded");
            items.set(key, value);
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
  return { disk, items, load, permitted };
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
