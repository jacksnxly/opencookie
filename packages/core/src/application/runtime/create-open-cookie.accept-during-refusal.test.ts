import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  type ConsentRuntimeTransitionEffect,
  type DecisionStore,
  type OpenCookie,
  type OpenCookieIdKind,
  type StorageLike,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// Another tab's grant is staged while this page starts, and that tab refuses
// right after this page read it. The visitor refuses here too, so this page
// first blocks the grant it read. A choice made during that block is this
// page's own grant: it runs its steps once, and both ports hear it.

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "personalization" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const policySnapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: catalogue.policy,
    policyVersion: "policy-1",
  });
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
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

function memoryStorage(): StorageLike {
  const entries = new Map<string, string>();
  return {
    getItem: (key) => entries.get(key) ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
    setItem: (key, value) => {
      entries.set(key, value);
    },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const idle = () => new Promise((resolve) => setTimeout(resolve, 20));

type Choice = (client: OpenCookie) => Promise<{ readonly outcome: string }>;

/** When the visitor refuses again, counted from the choice's own steps. */
type RefusedAgain = "before its ports" | "in broadcast" | "in reconcile";

/** Makes `choice` while this page's refusal is being broadcast. */
async function chooseDuringRefusal(
  choice: Choice,
  failWrites = false,
  again?: { readonly at: RefusedAgain; readonly refuse: Choice },
) {
  const shared = createLocalStorageDecisionStore({
    key: "opencookie.consent",
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: memoryStorage(),
  });
  let generated = 0;
  const base = {
    consentDurationMs: DAY_MS,
    idGenerator: (kind: OpenCookieIdKind) => `${kind}-${String(++generated)}`,
    now: () => NOW,
    ...runtimePolicy(),
  };
  const announcing = deferred();
  const announced = deferred();
  const other = createOpenCookie({
    ...base,
    broadcast: async (effect) => {
      if (effect.runtime.permittedPurposeIds.length === 0) return;
      announcing.resolve();
      await announced.promise;
    },
    store: shared,
  });

  let firstRead = true;
  let writesFail = false;
  const store: DecisionStore = {
    clear: () => shared.clear(),
    clearIfCurrent: (expected) => shared.clearIfCurrent(expected),
    compareAndSet: (expected, candidate) =>
      writesFail
        ? Promise.reject(new Error("write unavailable"))
        : shared.compareAndSet(expected, candidate),
    read: async () => {
      const result = await shared.read();
      if (firstRead) {
        firstRead = false;
        await other.rejectAll();
      }
      return result;
    },
  };
  const heard = {
    broadcast: [] as (readonly string[])[],
    reconcile: [] as (readonly string[])[],
  };
  let choosing: ReturnType<Choice> | undefined;
  let refusing: ReturnType<Choice> | undefined;
  const refuseAgain = async (at: RefusedAgain) => {
    if (again?.at !== at || refusing) return;
    // A port's own call is reentrant; the visitor's click comes after it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    refusing = again.refuse(page);
    await idle();
  };
  const page = createOpenCookie({
    ...base,
    broadcast: async (effect: ConsentRuntimeTransitionEffect) => {
      heard.broadcast.push(effect.runtime.permittedPurposeIds);
      if (effect.runtime.permittedPurposeIds.length > 0) {
        await refuseAgain("in broadcast");
      }
      if (effect.record?.method !== "reject-all" || choosing) return;
      writesFail = failWrites;
      choosing = choice(page);
      await idle();
      await refuseAgain("before its ports");
    },
    reconcile: async (effect) => {
      heard.reconcile.push(effect.runtime.permittedPurposeIds);
      if (effect.runtime.permittedPurposeIds.length > 0) {
        await refuseAgain("in reconcile");
      }
    },
    store,
  });

  await other.initialize();
  const granting = other.acceptAll();
  await announcing.promise;
  await page.rejectAll();
  announced.resolve();
  await granting;
  if (!choosing) throw new Error("The refusal was never broadcast.");
  const result = await choosing;
  const refused = await refusing;
  await idle();
  return {
    heard,
    page,
    refused,
    result,
    stored: () => shared.read(),
    writesWork: () => {
      writesFail = false;
    },
  };
}

describe("a choice made while a refusal blocks another tab's grant", () => {
  it.each([
    [
      "accept all",
      (client: OpenCookie) => client.acceptAll(),
      ["analytics", "personalization"],
    ],
    [
      "a save",
      (client: OpenCookie) => client.savePreferences(["analytics"]),
      ["analytics"],
    ],
  ] as const)("runs every step of %s once", async (_name, choice, purposes) => {
    const { heard, page, result, stored } = await chooseDuringRefusal(choice);

    expect(result.outcome).toBe("committed");
    const snapshot = page.getSnapshot();
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.grantActivation).toBe("active");
    expect(snapshot.runtime.permittedPurposeIds).toEqual(purposes);
    for (const port of ["broadcast", "reconcile"] as const) {
      expect(heard[port].filter((permits) => permits.length > 0)).toEqual([
        purposes,
      ]);
      expect(heard[port].at(-1)).toEqual(purposes);
    }
    const observed = await stored();
    expect(observed).toMatchObject({ status: "stored" });
    expect(observed).not.toHaveProperty("state.pendingGrant");
  });

  it("keeps a later refusal in charge of both ports", async () => {
    const { heard, page } = await chooseDuringRefusal((client) =>
      client.acceptAll(),
    );

    expect((await page.rejectAll()).outcome).toBe("committed");

    expect(page.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.getSnapshot().pendingGrant).toBeUndefined();
    expect(heard.broadcast.at(-1)).toEqual([]);
    expect(heard.reconcile.at(-1)).toEqual([]);
  });

  describe.each(["before its ports", "in broadcast", "in reconcile"] as const)(
    "refused again %s",
    (at) => {
      it.each([
        ["reject all", (client: OpenCookie) => client.rejectAll()],
        ["an empty save", (client: OpenCookie) => client.savePreferences([])],
        ["a withdrawal", (client: OpenCookie) => client.withdrawConsent()],
      ] as const)("ends refused by %s", async (_name, refuse) => {
        const { heard, page, refused, stored } = await chooseDuringRefusal(
          (client) => client.acceptAll(),
          false,
          { at, refuse },
        );

        expect(refused?.outcome).toBe("committed");
        expect(page.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
        expect(page.getSnapshot().pendingGrant).toBeUndefined();
        expect(heard.broadcast.at(-1)).toEqual([]);
        expect(heard.reconcile.at(-1)).toEqual([]);
        const observed = await stored();
        expect(observed).toMatchObject({ status: "stored" });
        expect(observed).not.toHaveProperty("state.pendingGrant");
        expect(JSON.stringify(observed)).not.toContain('"granted"');
      });
    },
  );

  it("still shows a choice whose save failed, and saves it on a retry", async () => {
    const { heard, page, writesWork } = await chooseDuringRefusal(
      (client) => client.acceptAll(),
      true,
    );

    expect(page.getSnapshot().pendingGrant?.phase).toBe("persistence");
    expect(page.getSnapshot().runtime.permittedPurposeIds).toEqual([]);

    writesWork();
    expect((await page.retryPendingGrant()).outcome).toBe("committed");
    expect(page.getSnapshot().pendingGrant).toBeUndefined();
    expect(heard.reconcile.at(-1)).toEqual(["analytics", "personalization"]);
  });
});
