import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../index.js";

// A refusal made after a start that could not read the store keeps its turn
// while it reads the store. A grant made meanwhile waits until the refusal is
// saved, as on a page that could read, and no longer: it does not wait for the
// refusal's broadcast or receipt. A refusal's reconcile holds a newer grant on
// any page, so there the page that could not read settles as one that could.

const KEY = "opencookie.consent";

type Port = "broadcast" | "reconcile" | "receipt";

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const flush = async () => {
  for (let turn = 0; turn < 4; turn += 1) await delay(0);
};

/** A tab whose `port` holds its next call: for `holdMs`, or for good. */
function tab(storage: Map<string, string>, port?: Port, holdMs?: number) {
  let unreadable = false;
  let holdNext = false;
  const call = (kind: Port) => () => {
    if (kind === port && holdNext) {
      holdNext = false;
      return holdMs === undefined
        ? new Promise<void>(() => undefined)
        : delay(holdMs);
    }
    return Promise.resolve();
  };
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Understand aggregate site usage.",
        id: "analytics",
        label: "Analytics",
        operationIds: ["aggregate-measurement"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["session"],
      },
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: [
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "measurement-service",
      },
    ],
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) {
    throw new Error("Test resource policy must be valid.");
  }
  let sequence = 0;
  const client = createOpenCookie({
    broadcast: call("broadcast"),
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => 1_700_000_000_000,
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: "policy-1",
    }),
    receipt: call("receipt"),
    reconcile: call("reconcile"),
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: createLocalStorageDecisionStore({
      key: KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: {
        getItem: (key) => {
          if (unreadable) throw new Error("The storage cannot be read.");
          return storage.get(key) ?? null;
        },
        removeItem: (key) => {
          storage.delete(key);
        },
        setItem: (key, value) => {
          storage.set(key, value);
        },
      },
    }),
  });
  return {
    client,
    holdNextCall: () => {
      holdNext = true;
    },
    setUnreadable: (value: boolean) => {
      unreadable = value;
    },
  };
}

/** A page load on an empty store, whose start reads it or cannot. */
async function start(
  storage: Map<string, string>,
  readable: boolean,
  port?: Port,
  holdMs?: number,
) {
  const page = tab(storage, port, holdMs);
  page.setUnreadable(!readable);
  await page.client.initialize();
  expect(page.client.getSnapshot().readiness).toBe(
    readable ? "ready" : "invalid",
  );
  page.setUnreadable(false);
  return page;
}

/** The outcome, or "still waiting" when it has not settled within `ms`. */
const within = (result: Promise<{ outcome: string }>, ms: number) =>
  Promise.race([
    result.then((settled) => settled.outcome),
    delay(ms).then(() => "still waiting"),
  ]);

describe("a grant made after a refusal on a page whose start could not read the store", () => {
  it.each<Port>(["broadcast", "receipt"])(
    "commits an Accept all made in the same turn while the Reject all's %s never settles",
    async (port) => {
      const storage = new Map<string, string>();
      const page = await start(storage, false, port);
      page.holdNextCall();

      void page.client.rejectAll();
      const accept = page.client.acceptAll();

      await expect(within(accept, 1_000)).resolves.toBe("committed");
      expect(storage.get(KEY)).toContain("accept-all");
    },
  );

  it("commits a save with Analytics on made after the Reject all is saved, while its receipt never settles", async () => {
    const storage = new Map<string, string>();
    const page = await start(storage, false, "receipt");
    page.holdNextCall();
    void page.client.rejectAll();
    await flush();
    expect(storage.get(KEY)).toContain("reject-all");

    const save = page.client.savePreferences(["analytics"]);

    await expect(within(save, 1_000)).resolves.toBe("committed");
  });

  it("keeps the newer Accept all once a slow receipt of the Reject all settles, in the tab and on the next page load", async () => {
    const storage = new Map<string, string>();
    const page = await start(storage, false, "receipt", 2_000);
    page.holdNextCall();

    const refusal = page.client.rejectAll();
    const accept = page.client.acceptAll();

    await expect(within(accept, 1_000)).resolves.toBe("committed");
    await refusal;
    await flush();
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    const next = tab(storage);
    await next.client.initialize();
    expect(next.client.getSnapshot().record?.method).toBe("accept-all");
    expect(next.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
  });

  it.each<Port>(["broadcast", "reconcile", "receipt"])(
    "settles an Accept all made after a Reject all whose %s never settles as a page that could read settles it",
    async (port) => {
      const settle = async (readable: boolean) => {
        const page = await start(new Map(), readable, port);
        page.holdNextCall();
        void page.client.rejectAll();
        return within(page.client.acceptAll(), 1_000);
      };

      const [unread, read] = await Promise.all([settle(false), settle(true)]);

      expect(unread).toBe(read);
    },
  );
});
