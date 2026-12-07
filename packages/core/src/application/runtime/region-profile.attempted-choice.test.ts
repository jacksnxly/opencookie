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
  type RegionProfileOptions,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";

// The opt-out region default applies only while no choice has been attempted
// on the page. A call the runtime rejects is an attempted choice too: whenever
// it comes, before, during or after the default's own port calls, the page
// then permits what it permits without a profile, and the ports hear that. A
// choice made while the default's broadcast is still pending ends the default
// before its reconcile.

const NOW = 1_700_000_000_000;
const DAY_MS = 86_400_000;
const STORAGE_KEY = "opencookie.consent";
const DEFAULT = "[advertising,analytics]";

const LISTED: RegionProfileOptions = {
  optOutPurposeIds: ["analytics", "advertising"],
  optOutRegions: ["US"],
  region: "US-CA",
};
const NOT_LISTED: RegionProfileOptions = { ...LISTED, region: "DE" };

type Client = ReturnType<typeof createOpenCookie>;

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

/** The basis of every allowed resource in a plan. */
function bases(plan: EffectiveAccessPlan): string[] {
  return plan.resources.flatMap((resource) =>
    resource.access === "allowed" ? [resource.basis] : [],
  );
}

interface Page {
  readonly client: Client;
  /** Each broadcast and reconcile call, with the purposes its effect permits. */
  readonly ports: string[];
  /** The basis of every allowed resource that a reconcile call carried. */
  readonly reconciledBases: string[];
  /** Settles the broadcast call that `holdBroadcast` held. */
  readonly release: () => void;
  readonly setUnreadable: (value: boolean) => void;
}

interface PageOptions {
  readonly at?: number;
  /** Holds the page's first broadcast call until `release`. */
  readonly holdBroadcast?: boolean;
  readonly regionProfile?: RegionProfileOptions;
}

/** A page on `entries`, by default in a listed region. */
function openPage(
  entries: Map<string, string>,
  { at = NOW, holdBroadcast = false, regionProfile = LISTED }: PageOptions = {},
): Page {
  const ports: string[] = [];
  const reconciledBases: string[] = [];
  let hold = holdBroadcast;
  let settleHeld: (() => void) | undefined;
  let unreadable = false;
  let sequence = 0;
  const port =
    (name: "broadcast" | "reconcile") =>
    (effect: ConsentRuntimeTransitionEffect): Promise<void> => {
      ports.push(`${name}:[${effect.runtime.permittedPurposeIds.join(",")}]`);
      if (name === "reconcile") {
        reconciledBases.push(...bases(effect.runtime.effectiveAccess));
      } else if (hold) {
        hold = false;
        return new Promise((resolve) => {
          settleHeld = resolve;
        });
      }
      return Promise.resolve();
    };
  const options = {
    broadcast: port("broadcast"),
    consentDurationMs: DAY_MS,
    idGenerator: (kind: OpenCookieIdKind) =>
      `${kind}-${String((sequence += 1))}`,
    now: () => at,
    ...runtimePolicy(),
    reconcile: port("reconcile"),
    regionProfile,
    store: createLocalStorageDecisionStore({
      key: STORAGE_KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: {
        getItem: (key) => {
          if (unreadable) throw new Error("The storage cannot be read.");
          return entries.get(key) ?? null;
        },
        removeItem: (key) => {
          entries.delete(key);
        },
        setItem: (key, value) => {
          entries.set(key, value);
        },
      },
    }),
  } satisfies OpenCookieOptions;
  return {
    client: createOpenCookie(options),
    ports,
    reconciledBases,
    release: () => {
      settleHeld?.();
    },
    setUnreadable: (value) => {
      unreadable = value;
    },
  };
}

function permitted(page: Page): readonly string[] {
  return page.client.getSnapshot().runtime.permittedPurposeIds;
}

function settled(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** A save the runtime rejects: it names a purpose the policy does not have. */
const rejectedSave = (client: Client) =>
  client.savePreferences(["analytics", "not-a-purpose"]);

describe("a call the runtime rejects, while the page shows the region default", () => {
  it("from a listener of the default's first publication, ends the default: no port call carries it, and the ports hear the page narrow", async () => {
    const entries = new Map<string, string>();
    const page = openPage(entries);
    let choice: ReturnType<typeof rejectedSave> | undefined;
    page.client.subscribe(() => {
      const shown = bases(page.client.getSnapshot().runtime.effectiveAccess);
      if (choice === undefined && shown.includes("opt-out-region")) {
        choice = rejectedSave(page.client);
      }
    });
    await page.client.initialize();
    await settled();
    const result = await choice;
    await settled();

    expect(result?.outcome).toBe("rejected");
    expect(permitted(page)).toEqual([]);
    expect(page.ports).toEqual(["reconcile:[]", "broadcast:[]"]);
    expect(entries.size).toBe(0);
  });

  it("while the default's broadcast is pending, ends the default before its reconcile, and the ports hear the page narrow", async () => {
    const entries = new Map<string, string>();
    const page = openPage(entries, { holdBroadcast: true });
    await page.client.initialize();
    await settled();
    expect(page.ports).toEqual([`broadcast:${DEFAULT}`]);

    const result = await rejectedSave(page.client);
    page.release();
    await settled();

    expect(result.outcome).toBe("rejected");
    expect(permitted(page)).toEqual([]);
    expect(page.ports).toEqual([
      `broadcast:${DEFAULT}`,
      "reconcile:[]",
      "broadcast:[]",
    ]);
    expect(entries.size).toBe(0);
  });

  it("after the default's ports ran, ends the default: the page narrows, the ports hear it, and the next page load applies the default again", async () => {
    const entries = new Map<string, string>();
    const page = openPage(entries);
    await page.client.initialize();
    await settled();
    const result = await rejectedSave(page.client);
    await settled();

    expect(result.outcome).toBe("rejected");
    expect(permitted(page)).toEqual([]);
    expect(page.ports).toEqual([
      `broadcast:${DEFAULT}`,
      `reconcile:${DEFAULT}`,
      "reconcile:[]",
      "broadcast:[]",
    ]);
    expect(entries.size).toBe(0);

    const next = openPage(entries);
    await next.client.initialize();
    await settled();
    expect(permitted(next)).toEqual(["advertising", "analytics"]);
  });

  it("made before the read, keeps the default from applying, and no port call runs", async () => {
    const page = openPage(new Map<string, string>());
    const result = await rejectedSave(page.client);
    await settled();

    expect(result.outcome).toBe("rejected");
    expect(permitted(page)).toEqual([]);
    expect(page.ports).toEqual([]);
  });

  for (const [order, both, outcomes, narrowsFirst] of [
    [
      "after an Accept all from the same listener, leaves the grant to stand: every port call carries the grant",
      (client: Client) => [client.acceptAll(), rejectedSave(client)],
      ["committed", "rejected"],
      false,
    ],
    [
      "before an Accept all from the same listener, narrows the page first, and then the grant stands",
      (client: Client) => [rejectedSave(client), client.acceptAll()],
      ["rejected", "committed"],
      true,
    ],
  ] as const) {
    it(order, async () => {
      const page = openPage(new Map<string, string>());
      let made: Promise<string[]> | undefined;
      page.client.subscribe(() => {
        const shown = bases(page.client.getSnapshot().runtime.effectiveAccess);
        if (made === undefined && shown.includes("opt-out-region")) {
          made = Promise.all(both(page.client)).then((results) =>
            results.map((result) => result.outcome),
          );
        }
      });
      await page.client.initialize();
      await settled();
      const results = await made;
      await settled();
      const grant = "[advertising,analytics,functional]";

      expect(results).toEqual(outcomes);
      expect(permitted(page)).toEqual([
        "advertising",
        "analytics",
        "functional",
      ]);
      expect(page.reconciledBases).not.toContain("opt-out-region");
      expect(page.ports.at(-1)?.endsWith(grant)).toBe(true);
      if (narrowsFirst) {
        expect(page.ports.slice(0, 2)).toEqual([
          "reconcile:[]",
          "broadcast:[]",
        ]);
      } else {
        expect(page.ports.every((call) => call.endsWith(grant))).toBe(true);
      }
    });
  }

  it("after a start that could not read the store, leaves the page as it found it: the default never showed there", async () => {
    const entries = new Map<string, string>();
    const page = openPage(entries);
    page.setUnreadable(true);
    await page.client.initialize();
    page.setUnreadable(false);
    await settled();
    const result = await rejectedSave(page.client);
    await settled();

    expect(result.outcome).toBe("rejected");
    expect(page.client.getSnapshot().readiness).toBe("invalid");
    expect(permitted(page)).toEqual([]);
    expect(page.ports).toEqual([]);
    expect(entries.size).toBe(0);
  });
});

describe("a choice made while the region default's broadcast is pending", () => {
  const choices: readonly (readonly [
    string,
    (client: Client) => Promise<{ readonly outcome: string }>,
    readonly string[],
  ])[] = [
    ["a Reject all", (client: Client) => client.rejectAll(), []],
    [
      "an Accept all",
      (client: Client) => client.acceptAll(),
      ["advertising", "analytics", "functional"],
    ],
  ];

  for (const [name, choose, after] of choices) {
    it(`${name} ends the default before its reconcile: no reconcile call carries the default`, async () => {
      const page = openPage(new Map<string, string>(), {
        holdBroadcast: true,
      });
      await page.client.initialize();
      await settled();
      const choice = choose(page.client);
      page.release();
      const result = await choice;
      await settled();

      expect(result.outcome).toBe("committed");
      expect(permitted(page)).toEqual(after);
      expect(page.ports[0]).toBe(`broadcast:${DEFAULT}`);
      expect(page.ports).toContain(`reconcile:[${after.join(",")}]`);
      expect(page.reconciledBases).not.toContain("opt-out-region");
    });
  }
});

describe("a withdrawal after a start that could not read the store", () => {
  // An expired grant is a record, not "no record at all", so the withdrawal
  // stores no objection over it. A page that could read withdraws the expired
  // grant it shows instead; either way the next load applies nothing.
  it("over an expired grant in a listed region, stores nothing, and the next load applies no default", async () => {
    const entries = new Map<string, string>();
    const earlier = openPage(entries, {
      at: NOW - 2 * DAY_MS,
      regionProfile: NOT_LISTED,
    });
    await earlier.client.initialize();
    await earlier.client.acceptAll();
    await settled();
    const stored = entries.get(STORAGE_KEY);
    expect(stored).toContain("accept-all");
    expect(stored).not.toContain("pendingGrant");

    const page = openPage(entries);
    page.setUnreadable(true);
    await page.client.initialize();
    page.setUnreadable(false);
    await settled();
    expect(page.client.getSnapshot().readiness).toBe("invalid");
    const result = await page.client.withdrawConsent();
    await settled();

    expect(result.outcome).toBe("not-applicable");
    expect(permitted(page)).toEqual([]);
    expect(entries.get(STORAGE_KEY)).toBe(stored);

    const next = openPage(entries);
    await next.client.initialize();
    await settled();
    expect(permitted(next)).toEqual([]);
    expect(next.ports.some((call) => call.endsWith(DEFAULT))).toBe(false);
  });
});
