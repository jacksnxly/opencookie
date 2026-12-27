import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentReceipt,
  type DecisionStore,
  type PersistedConsentState,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// A choice that was stored and took effect belongs in the consent log, also
// when the visitor replaces it before its last steps have run.

type Step = "broadcast" | "receipt" | "reconcile";

function page() {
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

  let stored: PersistedConsentState | null = null;
  let generated = 0;
  let clock = 1_700_000_000_000;
  const steps: string[] = [];
  const contexts: unknown[] = [];
  const receipts: ConsentReceipt[] = [];
  const hooks: Partial<Record<Step, () => Promise<void>>> & {
    /** Runs once, while the first accepted choice is written as active. */
    activating?:
      ((refuse: () => Promise<unknown>) => Promise<void>) | undefined;
  } = {};
  let refuse: () => Promise<unknown> = () => Promise.resolve();
  const run = async (step: Step) => {
    const hook = hooks[step];
    // A hook runs once, so the choice made in it is not held as well.
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete hooks[step];
    await hook?.();
  };
  const holds = (expected: PersistedConsentState | null) =>
    stored && expected
      ? persistedConsentStatesEqual(stored, expected)
      : stored === expected;
  const store: DecisionStore = {
    clear: () => {
      stored = null;
      return Promise.resolve();
    },
    clearIfCurrent: (expected) => {
      if (!holds(expected)) return Promise.resolve("conflict" as const);
      stored = null;
      return Promise.resolve("cleared" as const);
    },
    compareAndSet: async (expected, next) => {
      if (!holds(expected)) return { status: "conflict" };
      if (next.record && !next.pendingGrant) {
        const { activating } = hooks;
        hooks.activating = undefined;
        await activating?.(refuse);
      }
      stored = next;
      return { status: "written" };
    },
    read: () =>
      Promise.resolve(
        stored
          ? { state: stored, status: "stored" as const }
          : { status: "missing" as const },
      ),
  };
  const client = createOpenCookie({
    broadcast: ({ runtime }, context) => {
      contexts.push(context);
      if (context) refuse = context.rejectAll;
      steps.push(`broadcast ${runtime.permittedPurposeIds.join()}`);
      return run("broadcast");
    },
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String(++generated)}`,
    now: () => (clock += 1),
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy,
      policyVersion: "policy-1",
    }),
    receipt: (receipt, context) => {
      contexts.push(context);
      steps.push(`receipt ${receipt.method} ${receipt.persistenceStatus}`);
      receipts.push(receipt);
      return run("receipt");
    },
    reconcile: ({ runtime }) => {
      steps.push(`reconcile ${runtime.permittedPurposeIds.join()}`);
      return run("reconcile");
    },
    resourcePolicy: defined.resourcePolicy,
    store,
  });
  return { client, contexts, hooks, receipts, steps };
}

/** A callback that stays open until it is released. */
function held() {
  let release = (): void => undefined;
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  let enter = (): void => undefined;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  return {
    entered,
    hook: () => {
      enter();
      return open;
    },
    release: () => {
      release();
    },
  };
}

describe("a grant that took effect and is then replaced", () => {
  it.each([
    ["everything", ["analytics", "marketing"]],
    ["another purpose", ["marketing"]],
  ])(
    "sends its receipt when a choice of %s replaces it while reconcile runs",
    async (_name, second) => {
      const { client, hooks, receipts } = page();
      await client.initialize();
      const slow = held();
      hooks.reconcile = slow.hook;

      const first = client.savePreferences(["analytics"]);
      await slow.entered;
      expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
        "analytics",
      ]);
      const next = client.savePreferences(second);
      slow.release();
      const [replaced, saved] = await Promise.all([first, next]);

      expect(replaced.outcome).toBe("invalidated");
      expect(saved.outcome).toBe("committed");
      expect(receipts).toMatchObject([
        {
          decisions: [
            { decision: "granted", purposeId: "analytics" },
            { decision: "denied", purposeId: "marketing" },
          ],
          idempotencyKey: "transition-2:1",
          persistenceStatus: "confirmed",
          transitionId:
            "transition" in replaced && replaced.transition.transitionId,
        },
        { idempotencyKey: "transition-3:2", persistenceStatus: "confirmed" },
      ]);
      expect(receipts[0]?.occurredAt).toBe(receipts[0]?.decidedAt);
    },
  );

  it("hands that receipt the context of the choice's other callbacks", async () => {
    const { client, contexts, hooks, steps } = page();
    await client.initialize();
    const slow = held();
    hooks.reconcile = slow.hook;

    const first = client.savePreferences(["analytics"]);
    await slow.entered;
    const next = client.savePreferences(["marketing"]);
    slow.release();
    await Promise.all([first, next]);

    // Broadcast, corrective broadcast and receipt of the first choice.
    expect(steps[4]).toBe("receipt granular confirmed");
    expect(contexts[0]).toBeDefined();
    expect(contexts[2]).toBe(contexts[0]);
  });

  it("stops what the grant allowed before it sends the receipt", async () => {
    const { client, hooks, steps } = page();
    await client.initialize();
    const slow = held();
    hooks.reconcile = slow.hook;

    const first = client.savePreferences(["analytics"]);
    await slow.entered;
    const next = client.savePreferences(["marketing"]);
    steps.length = 0;
    slow.release();
    await Promise.all([first, next]);

    expect(steps.slice(0, 4)).toEqual([
      "broadcast ",
      "reconcile ",
      "receipt granular confirmed",
      "broadcast marketing",
    ]);
  });

  it("sends its receipt when the next choice follows at once", async () => {
    const { client, steps } = page();
    await client.initialize();

    const first = client.savePreferences(["analytics"]);
    while (!client.getSnapshot().runtime.permittedPurposeIds.length) {
      await Promise.resolve();
    }
    const next = client.savePreferences(["marketing"]);
    const [replaced] = await Promise.all([first, next]);

    expect(replaced.outcome).toBe("invalidated");
    expect(steps).toEqual([
      "broadcast analytics",
      "reconcile analytics",
      "broadcast ",
      "reconcile ",
      "receipt granular confirmed",
      "broadcast marketing",
      "reconcile marketing",
      "receipt granular confirmed",
    ]);
  });

  it("sends none when the site refuses it while it is still being written", async () => {
    const { client, hooks, receipts } = page();
    await client.initialize();
    let refused: Promise<unknown> | undefined;
    hooks.activating = (refuse) => {
      refused = refuse();
      return Promise.resolve();
    };

    await expect(client.acceptAll()).resolves.toMatchObject({
      outcome: "invalidated",
    });
    await expect(refused).resolves.toMatchObject({ outcome: "committed" });

    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(receipts.map(({ method }) => method)).toEqual(["reject-all"]);
  });

  it("sends none when the visitor refuses it while it is still being written", async () => {
    const { client, hooks, receipts, steps } = page();
    await client.initialize();
    const slow = held();
    hooks.activating = slow.hook;

    const first = client.savePreferences(["analytics"]);
    await slow.entered;
    const refused = client.rejectAll();
    const next = client.savePreferences(["marketing"]);
    slow.release();
    await Promise.all([first, refused, next]);

    // The page never applied the first choice.
    expect(steps).not.toContain("reconcile analytics");
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "marketing",
    ]);
    expect(receipts.map(({ idempotencyKey }) => idempotencyKey)).not.toContain(
      "transition-2:1",
    );
  });

  it("sends one receipt when it is replaced while the receipt is sent", async () => {
    const { client, hooks, receipts } = page();
    await client.initialize();
    const slow = held();
    hooks.receipt = slow.hook;

    const first = client.acceptAll();
    await slow.entered;
    const next = client.savePreferences(["analytics"]);
    slow.release();
    await Promise.all([first, next]);

    expect(receipts.map(({ method }) => method)).toEqual([
      "accept-all",
      "granular",
    ]);
  });

  it("does not hold up the newer choice while that receipt is sent", async () => {
    const { client, hooks, receipts } = page();
    await client.initialize();
    const slow = held();
    hooks.reconcile = slow.hook;

    const first = client.savePreferences(["analytics"]);
    await slow.entered;
    const log = held();
    hooks.receipt = log.hook;
    const next = client.savePreferences(["marketing"]);
    slow.release();
    await log.entered;

    await expect(next).resolves.toMatchObject({ outcome: "committed" });
    await expect(first).resolves.toMatchObject({ outcome: "invalidated" });
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "marketing",
    ]);
    expect(receipts).toHaveLength(2);
    log.release();
  });

  it("takes a refusal made in that receipt's callback", async () => {
    const { client, hooks, receipts } = page();
    await client.initialize();
    const slow = held();
    hooks.reconcile = slow.hook;

    const first = client.savePreferences(["analytics"]);
    await slow.entered;
    let refusal: ReturnType<typeof client.rejectAll> | undefined;
    hooks.receipt = () => {
      refusal = client.rejectAll();
      return Promise.resolve();
    };
    const next = client.savePreferences(["marketing"]);
    slow.release();
    await Promise.all([first, next]);

    expect((await refusal)?.outcome).toBe("committed");
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(receipts.at(-1)?.method).toBe("reject-all");
  });

  it("keeps the answer when that receipt cannot be sent", async () => {
    const { client, hooks, receipts } = page();
    await client.initialize();
    const slow = held();
    hooks.reconcile = slow.hook;

    const first = client.acceptAll();
    await slow.entered;
    hooks.receipt = () => Promise.reject(new Error("log unavailable"));
    const next = client.savePreferences(["analytics"]);
    slow.release();

    await expect(first).resolves.toMatchObject({ outcome: "invalidated" });
    await expect(next).resolves.toMatchObject({ outcome: "committed" });
    expect(receipts.map(({ method }) => method)).toEqual([
      "accept-all",
      "granular",
    ]);
  });

  it("sends none for a grant that is replaced before it takes effect", async () => {
    const { client, hooks, receipts } = page();
    await client.initialize();
    const slow = held();
    hooks.broadcast = slow.hook;

    const first = client.acceptAll();
    await slow.entered;
    const next = client.rejectAll();
    slow.release();
    await Promise.all([first, next]);

    expect(receipts.map(({ method }) => method)).toEqual(["reject-all"]);
  });
});
