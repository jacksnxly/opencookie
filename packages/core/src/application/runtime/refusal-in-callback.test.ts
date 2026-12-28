import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type DecisionStore,
  type OpenCookiePortContext,
  type PersistedConsentState,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// A site's own callback may refuse while it applies a choice. That choice waits
// for the refusal, so the refusal must not wait for anything behind it.

const refusals = ["rejectAll", "withdrawConsent"] as const;

/** Tabs that share one store. A clear answers well after it has cleared. */
function browser() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "marketing" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const { policy } = catalogue;
  const defined = defineResourcePolicy({ policy, resources: [], services: [] });
  if (!defined.ok) throw new Error("Resource policy must be valid.");

  let stored: PersistedConsentState | null = null;
  let generated = 0;
  let clock = 1_700_000_000_000;
  const faults = { write: (): boolean => false };
  const holds = (expected: PersistedConsentState | null) =>
    stored && expected
      ? persistedConsentStatesEqual(stored, expected)
      : stored === expected;
  const store: DecisionStore = {
    clear: async () => {
      await Promise.resolve();
      stored = null;
    },
    clearIfCurrent: async (expected) => {
      await Promise.resolve();
      if (!holds(expected)) return "conflict";
      stored = null;
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      return "cleared";
    },
    compareAndSet: async (expected, next) => {
      await Promise.resolve();
      if (faults.write()) throw new Error("The store is full.");
      if (!holds(expected)) return { status: "conflict" };
      stored = next;
      return { status: "written" };
    },
    read: async () => {
      await Promise.resolve();
      return stored
        ? { state: stored, status: "stored" }
        : { status: "missing" };
    },
  };
  const tab = (
    callback: (
      port: "broadcast" | "reconcile",
      context?: OpenCookiePortContext,
    ) => Promise<void> = () => Promise.resolve(),
  ) =>
    createOpenCookie({
      broadcast: (_, context) => callback("broadcast", context),
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => (clock += 1),
      policySnapshot: createPolicySnapshot({
        catalogueRevision: "catalogue-1",
        policy,
        policyVersion: "policy-1",
      }),
      receipt: () => Promise.resolve(),
      reconcile: (_, context) => callback("reconcile", context),
      resourcePolicy: defined.resourcePolicy,
      store,
    });
  return {
    faults,
    granted: () =>
      Object.entries(stored?.record?.decisions ?? {})
        .filter(([, value]) => value === "granted")
        .map(([purposeId]) => purposeId),
    tab,
  };
}

/** The outcome, or "unanswered" once nothing on the page is left to run. */
const answer = (choice: Promise<{ readonly outcome: string }> | undefined) =>
  Promise.race([
    Promise.resolve(choice).then((result) => result?.outcome ?? "not made"),
    new Promise<string>((resolve) =>
      setTimeout(() => {
        resolve("unanswered");
      }, 20),
    ),
  ]);

describe.each(refusals)("%s inside a callback", (refusal) => {
  it.each([
    ["waits for its refusal", true],
    ["does not wait for its refusal", false],
  ])(
    "is saved over what another tab chose meanwhile, when the callback %s",
    async (_, waits) => {
      const { granted, tab } = browser();
      const other = tab();
      let refused: Promise<{ readonly outcome: string }> | undefined;
      const page = tab(async (port, context) => {
        if (refused || !context || port !== "broadcast") return;
        await other.initialize();
        await other.savePreferences(["marketing"]);
        refused = context[refusal]();
        if (waits) await refused;
      });
      await page.initialize();

      const accepted = page.acceptAll();

      expect(await answer(accepted)).toBe("invalidated");
      expect(await answer(refused)).toBe("committed");
      expect(granted()).toEqual([]);
      expect(page.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect(await answer(page.acceptAll())).toBe("committed");
      expect(granted()).toEqual(["analytics", "marketing"]);
    },
  );

  it("gives way to a choice the visitor makes while it reads the store", async () => {
    const { granted, tab } = browser();
    const other = tab();
    let refused: Promise<{ readonly outcome: string }> | undefined;
    let newer: Promise<{ readonly outcome: string }> | undefined;
    const page = tab(async (port, context) => {
      if (refused || !context || port !== "broadcast") return;
      await other.initialize();
      await other.savePreferences(["marketing"]);
      refused = context[refusal]();
      newer = page.savePreferences(["analytics"]);
      await refused;
    });
    await page.initialize();

    const accepted = page.acceptAll();

    expect(await answer(accepted)).toBe("invalidated");
    expect(["invalidated", "not-applicable", "unchanged"]).toContain(
      await answer(refused),
    );
    // As on any page, a save does not replace what another tab stored unseen.
    expect(await answer(newer)).toBe("pending");
    expect(granted()).toEqual(["marketing"]);
    expect(page.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(await answer(page.savePreferences(["analytics"]))).toBe("committed");
    expect(granted()).toEqual(["analytics"]);
  });

  it("leaves nothing permitted when it cannot be saved over another tab's choice", async () => {
    const { faults, granted, tab } = browser();
    const other = tab();
    let refused: Promise<{ readonly outcome: string }> | undefined;
    const page = tab(async (port, context) => {
      if (refused || !context || port !== "broadcast") return;
      await other.initialize();
      await other.savePreferences(["marketing"]);
      faults.write = () => true;
      refused = context[refusal]();
    });
    await page.initialize();

    const accepted = page.acceptAll();

    expect(await answer(accepted)).toBe("invalidated");
    expect(await answer(refused)).toBe("degraded");
    expect(granted()).toEqual([]);
    expect(page.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });

  it("is saved when it finds what the page itself has just cleared", async () => {
    const { faults, granted, tab } = browser();
    let interrupted: OpenCookiePortContext | undefined;
    let refused: Promise<{ readonly outcome: string }> | undefined;
    const page = tab((port, context) => {
      // Each choice has its own context. This refuses in the second one's.
      interrupted ??= context;
      if (port === "reconcile" && context !== interrupted) {
        refused ??= context?.[refusal]();
      }
      return Promise.resolve();
    });
    await page.initialize();
    let writes = 0;
    faults.write = () => ++writes === 2;

    const first = page.savePreferences(["analytics"]);
    const second = page.savePreferences(["marketing"]);

    expect(await answer(first)).toBe("invalidated");
    expect(await answer(second)).toBe("invalidated");
    expect(await answer(refused)).toBe("committed");
    expect(granted()).toEqual([]);
    expect(await answer(page.acceptAll())).toBe("committed");
  });
});
