import { describe, expect, it } from "vitest";

import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentRuntimeTransitionEffect,
  type EffectiveAccessPlan,
  type OpenCookieIdKind,
  type OpenCookieOptions,
  type StorageLike,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// A choice made from a listener of the opt-out region default's first
// publication. The listener runs inside that publication, before the default's
// ports have run. A withdrawal there stores the objection, as one made after
// the publication does, and no choice made there lets the default's queued
// ports run afterwards.

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;
const STORAGE_KEY = "opencookie.consent";

type Client = ReturnType<typeof createOpenCookie>;

const PROFILE = {
  optOutPurposeIds: ["analytics", "advertising"],
  optOutRegions: ["US"],
  region: "US-CA",
} as const;

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [
        { id: "analytics" },
        { dependsOn: ["analytics"], id: "advertising" },
        { id: "functional" },
      ],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const policySnapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-policy-1",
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
      {
        access: "optional",
        id: "advertising-script",
        purposeIds: ["advertising"],
        serviceId: "ads",
      },
      {
        access: "optional",
        id: "functional-script",
        purposeIds: ["functional"],
        serviceId: "support-chat",
      },
    ],
    services: [{ id: "ads" }, { id: "metrics" }, { id: "support-chat" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return { policySnapshot, resourcePolicy: resources.resourcePolicy };
}

function memoryStorage(entries: Map<string, string>): StorageLike {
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

/** The basis of every allowed resource in a plan. */
function bases(plan: EffectiveAccessPlan): string[] {
  return plan.resources.flatMap((resource) =>
    resource.access === "allowed" ? [resource.basis] : [],
  );
}

function permitted(effect: ConsentRuntimeTransitionEffect): string {
  return `[${effect.runtime.permittedPurposeIds.join(",")}]`;
}

interface Page {
  readonly client: Client;
  readonly entries: Map<string, string>;
  /** Each broadcast and reconcile call, with the purposes its effect permits. */
  readonly ports: string[];
  /** The basis of every allowed resource that a port call carried. */
  readonly portBases: string[];
}

/** A first visit in a listed region, with an empty store. */
function openPage(): Page {
  const entries = new Map<string, string>();
  const ports: string[] = [];
  const portBases: string[] = [];
  let sequence = 0;
  const port = (name: string) => (effect: ConsentRuntimeTransitionEffect) => {
    ports.push(`${name}:${permitted(effect)}`);
    portBases.push(...bases(effect.runtime.effectiveAccess));
    return Promise.resolve();
  };
  const options = {
    broadcast: port("broadcast"),
    consentDurationMs: DAY_MS,
    idGenerator: (kind: OpenCookieIdKind) =>
      `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
    ...runtimePolicy(),
    reconcile: port("reconcile"),
    regionProfile: PROFILE,
    store: createLocalStorageDecisionStore({
      key: STORAGE_KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: memoryStorage(entries),
    }),
  } satisfies OpenCookieOptions;
  return { client: createOpenCookie(options), entries, portBases, ports };
}

function storedMethod(page: Page): unknown {
  const raw = page.entries.get(STORAGE_KEY);
  if (raw === undefined) return undefined;
  const state = JSON.parse(raw) as { record?: { method?: unknown } };
  return state.record?.method;
}

function settled(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Initializes the page and makes `choose` once, from the listener of the
 * first publication that shows the default.
 */
async function chooseFromFirstPublication<Result>(
  page: Page,
  choose: (client: Client) => Promise<Result>,
): Promise<{ readonly result: Result; readonly shownDefault: boolean }> {
  let choice: Promise<Result> | undefined;
  let shownDefault = false;
  page.client.subscribe(() => {
    if (choice !== undefined) return;
    const shown = bases(page.client.getSnapshot().runtime.effectiveAccess);
    if (!shown.includes("opt-out-region")) return;
    shownDefault = true;
    choice = choose(page.client);
  });
  await page.client.initialize();
  await settled();
  if (choice === undefined) {
    throw new Error("No publication showed the default.");
  }
  const result = await choice;
  await settled();
  return { result, shownDefault };
}

describe("a choice made from a listener of the region default's first publication", () => {
  it("a withdrawal stores the objection and the default's ports never run", async () => {
    const page = openPage();

    const { result, shownDefault } = await chooseFromFirstPublication(
      page,
      (client) => client.withdrawConsent(),
    );

    expect(shownDefault).toBe(true);
    expect(result.outcome).toBe("committed");
    expect(storedMethod(page)).toBe("reject-all");
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.portBases).not.toContain("opt-out-region");
    expect(page.ports.filter((call) => call.startsWith("reconcile:"))).toEqual([
      "reconcile:[]",
    ]);
  });

  it("a Reject all stores the objection and the default's ports never run", async () => {
    const page = openPage();

    const { result } = await chooseFromFirstPublication(page, (client) =>
      client.rejectAll(),
    );

    expect(result.outcome).toBe("committed");
    expect(storedMethod(page)).toBe("reject-all");
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.portBases).not.toContain("opt-out-region");
    expect(page.ports.filter((call) => call.startsWith("reconcile:"))).toEqual([
      "reconcile:[]",
    ]);
  });

  it("an Accept all is the only grant the ports carry", async () => {
    const page = openPage();

    const { result } = await chooseFromFirstPublication(page, (client) =>
      client.acceptAll(),
    );

    expect(result.outcome).toBe("committed");
    expect(storedMethod(page)).toBe("accept-all");
    expect(page.portBases).not.toContain("opt-out-region");
    expect(page.ports.filter((call) => call.startsWith("reconcile:"))).toEqual([
      "reconcile:[advertising,analytics,functional]",
    ]);
  });

  it("a withdrawal after the publication still stores the objection, as it does on main", async () => {
    const page = openPage();
    await page.client.initialize();
    await settled();
    expect(page.portBases).toContain("opt-out-region");

    const result = await page.client.withdrawConsent();
    await settled();

    expect(result.outcome).toBe("committed");
    expect(storedMethod(page)).toBe("reject-all");
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(
      page.ports.filter((call) => call.startsWith("reconcile:")).at(-1),
    ).toBe("reconcile:[]");
  });
});
