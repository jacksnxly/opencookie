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

// More choices made from a listener of the opt-out region default's first
// publication: an objection whose write fails, an Accept all whose write fails,
// and a save. Whatever the choice and however its write ends, the default's
// queued ports never run after it, so they carry only what the choice permits.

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

/** When set, every write to the store throws, as a full or blocked storage does. */
let failWrites = false;

function memoryStorage(entries: Map<string, string>): StorageLike {
  return {
    getItem: (key) => entries.get(key) ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
    setItem: (key, value) => {
      if (failWrites) throw new Error("The storage cannot be written.");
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
  writesFail = false,
): Promise<{ readonly result: Result; readonly shownDefault: boolean }> {
  let choice: Promise<Result> | undefined;
  let shownDefault = false;
  failWrites = false;
  page.client.subscribe(() => {
    if (choice !== undefined) return;
    const shown = bases(page.client.getSnapshot().runtime.effectiveAccess);
    if (!shown.includes("opt-out-region")) return;
    shownDefault = true;
    failWrites = writesFail;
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

describe("more choices made from a listener of the region default's first publication", () => {
  const objections: readonly (readonly [
    string,
    (client: Client) => Promise<{ readonly outcome: string }>,
  ])[] = [
    ["a withdrawal", (client: Client) => client.withdrawConsent()],
    ["a Reject all", (client: Client) => client.rejectAll()],
    [
      "a save with everything off",
      (client: Client) => client.savePreferences([]),
    ],
  ];

  for (const [name, choose] of objections) {
    it(`${name} whose write fails keeps the page blocked, and the default's ports never run`, async () => {
      const page = openPage();

      const { result, shownDefault } = await chooseFromFirstPublication(
        page,
        choose,
        true,
      );
      failWrites = false;

      expect(shownDefault).toBe(true);
      expect(result.outcome).toBe("degraded");
      expect(storedMethod(page)).toBeUndefined();
      expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect(page.client.getSnapshot().lastPersistenceStatus).toBe("failed");
      expect(page.portBases).not.toContain("opt-out-region");
      expect(page.ports).toEqual(["broadcast:[]", "reconcile:[]"]);
    });
  }

  it("an Accept all whose write fails permits nothing, and the default's ports never run", async () => {
    const page = openPage();

    const { result } = await chooseFromFirstPublication(
      page,
      (client) => client.acceptAll(),
      true,
    );
    failWrites = false;

    expect(result.outcome).toBe("pending");
    expect(storedMethod(page)).toBeUndefined();
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.portBases).not.toContain("opt-out-region");
    expect(page.ports).toEqual(["broadcast:[]", "reconcile:[]"]);
  });

  it("a save with only Analytics on is the only grant the ports carry", async () => {
    const page = openPage();

    const { result } = await chooseFromFirstPublication(page, (client) =>
      client.savePreferences(["analytics"]),
    );

    expect(result.outcome).toBe("committed");
    expect(storedMethod(page)).toBe("granular");
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(page.portBases).not.toContain("opt-out-region");
    expect(page.ports).toEqual([
      "broadcast:[analytics]",
      "reconcile:[analytics]",
    ]);
  });

  it("a save with everything off stores the objection, and the default's ports never run", async () => {
    const page = openPage();

    const { result } = await chooseFromFirstPublication(page, (client) =>
      client.savePreferences([]),
    );

    expect(result.outcome).toBe("committed");
    expect(storedMethod(page)).toBe("granular");
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.portBases).not.toContain("opt-out-region");
    expect(page.ports).toEqual(["broadcast:[]", "reconcile:[]"]);
  });
});
