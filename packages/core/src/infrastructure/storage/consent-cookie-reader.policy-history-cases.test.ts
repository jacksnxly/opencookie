import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  resolveGpcRestrictions,
  resolveGpcSignal,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
  type PolicySnapshot,
} from "../../domain.js";
import {
  createOpenCookie,
  type DecisionStore,
  type OpenCookie,
  type PersistedConsentState,
  type PersistedDecisionRecord,
  type ProcessingRestrictionSet,
} from "../../index.js";
import {
  createConsentCookieReader,
  type ConsentCookieReadResult,
  type InstalledOpenCookiePolicy,
} from "../../server.js";

// A change that only removes a purpose, or that touches only a purpose the
// decision denied, leaves the stored decision current. These cases are the
// ones the locked file does not cover. Every stored state is one a real
// browser wrote.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const DURATION = 180 * DAY;

const purpose = (
  id: string,
  options?: {
    readonly dependsOn?: readonly string[];
    readonly disclosure?: string;
  },
): PolicyPurposeDefinition => ({
  dataCategoryIds: ["usage-event"],
  ...(options?.dependsOn === undefined ? {} : { dependsOn: options.dependsOn }),
  disclosure: options?.disclosure ?? `${id} disclosure.`,
  id,
  label: id,
  operationIds: ["aggregate-measurement"],
  providerIds: ["site-operator"],
  recipientIds: ["site-operator"],
  retentionIds: ["session"],
});

function catalogue(
  policyVersion: string,
  purposes: readonly PolicyPurposeDefinition[],
) {
  const policy: PolicyDefinition = {
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes,
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  };
  const defined = definePolicy(policy);
  if (!defined.ok) throw new Error("Test policy must be valid.");
  const resources = defineResourcePolicy({
    policy: defined.policy,
    resources: [],
    services: [],
  });
  if (!resources.ok) throw new Error("Test resources must be valid.");
  return {
    policy,
    resourcePolicy: resources.resourcePolicy,
    snapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: defined.policy,
      policyVersion,
    }),
  };
}

type Catalogue = ReturnType<typeof catalogue>;

const ANALYTICS = purpose("analytics");
const SHARING = purpose("sharing", { dependsOn: ["analytics"] });
const ADVERTISING = purpose("advertising", {
  disclosure: "Advertising disclosure.",
});
const ADVERTISING_REVISED = purpose("advertising", {
  disclosure: "Advertising disclosure, revised.",
});

const V1 = catalogue("policy-1", [ANALYTICS, SHARING, ADVERTISING]);
const V2 = catalogue("policy-2", [
  ANALYTICS,
  SHARING,
  ADVERTISING_REVISED,
  purpose("functional"),
]);
// Removes advertising and adds nothing.
const V2R = catalogue("policy-2r", [ANALYTICS, SHARING]);
// Changes only advertising's disclosure.
const V2D = catalogue("policy-2d", [ANALYTICS, SHARING, ADVERTISING_REVISED]);
// v2 plus a new purpose.
const V3 = catalogue("policy-3", [
  ANALYTICS,
  SHARING,
  ADVERTISING_REVISED,
  purpose("functional"),
  purpose("personalization"),
]);
const V3_HISTORY = [installed(V3), installed(V2), installed(V1)];
const V3_SNAPSHOTS = [V3.snapshot, V2.snapshot, V1.snapshot];

function installed(version: Catalogue): InstalledOpenCookiePolicy {
  return {
    catalogueDigest: version.snapshot.catalogueDigest,
    catalogueRevision: version.snapshot.catalogueRevision,
    decisionSurfaceDigest: version.snapshot.decisionSurfaceDigest,
    policy: version.policy,
    policyVersion: version.snapshot.policyVersion,
  };
}

function historyOf(version: Catalogue): readonly InstalledOpenCookiePolicy[] {
  return [installed(version), installed(V1)];
}

function memoryStore(initial: PersistedConsentState | null = null) {
  let state = initial;
  const writes: PersistedConsentState[] = [];
  let acceptsSaves = true;
  const unavailable = () =>
    Promise.reject(new Error("decision storage unavailable"));
  const store: DecisionStore = {
    clear: () => {
      if (!acceptsSaves) return unavailable();
      state = null;
      return Promise.resolve();
    },
    clearIfCurrent: () => {
      if (!acceptsSaves) return unavailable();
      state = null;
      return Promise.resolve("cleared" as const);
    },
    compareAndSet: (_expected, candidate) => {
      writes.push(structuredClone(candidate));
      if (!acceptsSaves) return unavailable();
      state = candidate;
      return Promise.resolve({ status: "written" as const });
    },
    read: () =>
      Promise.resolve(
        state === null
          ? { status: "missing" as const }
          : { state, status: "stored" as const },
      ),
  };
  return {
    holdSaves: () => {
      acceptsSaves = false;
    },
    store,
    writes,
  };
}

function cookie(state: PersistedConsentState): string {
  return `opencookie-consent=${encodeURIComponent(
    JSON.stringify({ ...state, schemaVersion: 1 }),
  )}`;
}

function gpcSignal(purposeIds: readonly string[]): ProcessingRestrictionSet {
  const navigationId = "https://shop.example/";
  return resolveGpcRestrictions({
    resolution: resolveGpcSignal({
      navigationId,
      observations: [
        {
          navigationId,
          observedAtMs: NOW,
          source: "browser",
          value: "enabled",
        },
      ],
    }),
    whenEnabled: { purposeIds },
  });
}

function open(
  version: Catalogue,
  store: DecisionStore,
  now: number,
  extra?: {
    readonly history?: readonly PolicySnapshot[];
    readonly restrictions?: ProcessingRestrictionSet;
  },
) {
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: DURATION,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => now,
    ...(extra?.history === undefined ? {} : { policyHistory: extra.history }),
    policySnapshot: version.snapshot,
    ...(extra?.restrictions === undefined
      ? {}
      : { privacyRestrictions: extra.restrictions }),
    resourcePolicy: version.resourcePolicy,
    store,
  });
}

function shown(client: OpenCookie) {
  const snapshot = client.getSnapshot();
  return {
    permittedPurposeIds: snapshot.runtime.permittedPurposeIds,
    prompt:
      snapshot.runtime.policyReconciliation?.prompt ??
      snapshot.runtime.consentEvaluation.prompt,
  };
}

async function decideOn(
  version: Catalogue,
  choose: (client: OpenCookie) => Promise<{ readonly outcome: string }>,
  now = NOW,
) {
  const jar = memoryStore();
  const client = open(version, jar.store, now);
  await client.initialize();
  const result = await choose(client);
  if (result.outcome !== "committed") {
    throw new Error(`Browser did not store the decision (${result.outcome}).`);
  }
  const state = jar.writes.at(-1);
  if (state?.record === undefined) {
    throw new Error("Browser stored no decision.");
  }
  return state;
}

async function load(
  state: PersistedConsentState,
  version: Catalogue,
  now: number,
  extra?: {
    readonly history?: readonly PolicySnapshot[];
    readonly restrictions?: ProcessingRestrictionSet;
  },
) {
  const jar = memoryStore(structuredClone(state));
  const client = open(version, jar.store, now, extra);
  await client.initialize();
  expect(client.getSnapshot().readiness).toBe("ready");
  return { client, jar };
}

function withoutPurpose(
  record: PersistedDecisionRecord,
  purposeId: string,
): PersistedDecisionRecord {
  const decisions: Record<string, "denied" | "granted"> = {};
  for (const [id, decision] of Object.entries(record.decisions)) {
    if (id !== purposeId) decisions[id] = decision;
  }
  return { ...record, decisions };
}

function recordOf(state: PersistedConsentState): PersistedDecisionRecord {
  if (state.record === undefined) {
    throw new Error("Stored state has no decision record.");
  }
  return state.record;
}

function readCookie(
  header: string,
  version: Catalogue,
  options?: {
    readonly gpcPurposeIds?: readonly string[];
    readonly history?: readonly InstalledOpenCookiePolicy[];
    readonly now?: number;
  },
): ConsentCookieReadResult {
  return createConsentCookieReader({
    ...(options?.gpcPurposeIds === undefined
      ? {}
      : { globalPrivacyControl: { purposeIds: options.gpcPurposeIds } }),
    installedPolicy: installed(version),
    ...(options?.history === undefined
      ? {}
      : { policyHistory: options.history }),
  }).read(header, {
    now: options?.now ?? NOW,
    ...(options?.gpcPurposeIds === undefined ? {} : { secGpc: "1" }),
  });
}

async function carried(
  version: Catalogue,
  choose: (client: OpenCookie) => Promise<{ readonly outcome: string }>,
  decidedAt = NOW,
) {
  const state = await decideOn(V1, choose, decidedAt);
  const tab = await load(state, version, NOW, {
    history: [version.snapshot, V1.snapshot],
  });
  const record = recordOf(state);
  return {
    browser: shown(tab.client),
    header: cookie(state),
    record,
  };
}

function expectActiveDecision(
  result: ConsentCookieReadResult,
  browser: {
    readonly permittedPurposeIds: readonly string[];
    readonly prompt: boolean;
  },
  record: PersistedDecisionRecord,
) {
  expect(result).toEqual({
    decidedAt: record.decidedAt,
    expiresAt: record.expiresAt,
    method: record.method,
    permittedPurposeIds: browser.permittedPurposeIds,
    policyVersion: record.policyVersion,
    prompt: browser.prompt,
    status: "active",
  });
}

async function stageChoice(
  stored: PersistedConsentState,
  version: Catalogue,
  choose: (client: OpenCookie) => Promise<{ readonly outcome: string }>,
  when = NOW,
  extra?: {
    readonly history?: readonly PolicySnapshot[];
    readonly restrictions?: ProcessingRestrictionSet;
  },
) {
  const tab = await load(stored, version, when, extra);
  const before = tab.jar.writes.length;
  tab.jar.holdSaves();
  const result = await choose(tab.client);
  const staged = tab.jar.writes[before];
  if (staged === undefined) throw new Error("The choice staged no cookie.");
  return { browser: shown(tab.client), result, staged };
}

describe("an earlier decision whose reconciliation is current", () => {
  it("reads a v1 accept-all under a policy that only removed a purpose", async () => {
    const { browser, header, record } = await carried(V2R, (client) =>
      client.acceptAll(),
    );

    expect(record).toMatchObject({
      method: "accept-all",
      policyVersion: "policy-1",
    });
    expect(browser).toEqual({
      permittedPurposeIds: ["analytics", "sharing"],
      prompt: false,
    });
    expectActiveDecision(
      readCookie(header, V2R, { history: historyOf(V2R) }),
      browser,
      record,
    );
  });

  it("reads a v1 analytics grant under a policy that only removed a purpose", async () => {
    const { browser, header, record } = await carried(V2R, (client) =>
      client.savePreferences(["analytics"]),
    );

    expect(record).toMatchObject({
      method: "granular",
      policyVersion: "policy-1",
    });
    expect(browser).toEqual({
      permittedPurposeIds: ["analytics"],
      prompt: false,
    });
    expectActiveDecision(
      readCookie(header, V2R, { history: historyOf(V2R) }),
      browser,
      record,
    );
  });

  it("reads a v1 grant of the purposes a disclosure change did not touch", async () => {
    const { browser, header, record } = await carried(V2D, (client) =>
      client.savePreferences(["analytics", "sharing"]),
    );

    expect(record).toMatchObject({
      method: "granular",
      policyVersion: "policy-1",
    });
    expect(browser).toEqual({
      permittedPurposeIds: ["analytics", "sharing"],
      prompt: false,
    });
    expectActiveDecision(
      readCookie(header, V2D, { history: historyOf(V2D) }),
      browser,
      record,
    );
  });

  it("reads a v1 reject-all under a disclosure change of a purpose it denied", async () => {
    const { browser, header, record } = await carried(V2D, (client) =>
      client.rejectAll(),
    );

    expect(record).toMatchObject({
      method: "reject-all",
      policyVersion: "policy-1",
    });
    expect(browser).toEqual({ permittedPurposeIds: [], prompt: false });
    expectActiveDecision(
      readCookie(header, V2D, { history: historyOf(V2D) }),
      browser,
      record,
    );
  });

  it("permits no purpose the same decision lacks when a choice is still being stored", async () => {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const stored = readCookie(cookie(state), V2R, { history: historyOf(V2R) });
    const { browser, result, staged } = await stageChoice(
      state,
      V2R,
      (client) => client.savePreferences(["analytics", "sharing"]),
      NOW,
      { history: [V2R.snapshot, V1.snapshot] },
    );

    expect(result.outcome).toBe("pending");
    expect(browser).toEqual({
      permittedPurposeIds: ["analytics", "sharing"],
      prompt: false,
    });
    const pending = readCookie(cookie(staged), V2R, {
      history: historyOf(V2R),
    });
    expect(pending.permittedPurposeIds).toEqual(browser.permittedPurposeIds);
    expect(pending.prompt).toBe(browser.prompt);
    expect(stored.permittedPurposeIds).toEqual(
      expect.arrayContaining([...pending.permittedPurposeIds]),
    );
  });
});

describe("a choice still being stored over an expired or withdrawn earlier decision", () => {
  const decidedAt = NOW - 179 * DAY;
  const readAt = NOW + 2 * DAY;

  async function stagedUnder(
    storedVersion: Catalogue,
    tabVersion: Catalogue,
    choose: (client: OpenCookie) => Promise<{ readonly outcome: string }>,
    next: (client: OpenCookie) => Promise<{ readonly outcome: string }>,
  ) {
    const state = await decideOn(storedVersion, choose, decidedAt);
    const staged = await stageChoice(state, tabVersion, next, NOW, {
      ...(storedVersion === tabVersion
        ? {}
        : { history: [tabVersion.snapshot, storedVersion.snapshot] }),
    });
    expect(staged.result.outcome).toBe("pending");
    return { record: recordOf(state), staged: staged.staged };
  }

  it("keeps an expired earlier decision expired", async () => {
    const carried = await stagedUnder(
      V1,
      V2,
      (client) => client.acceptAll(),
      (client) => client.savePreferences(["analytics", "sharing"]),
    );
    const current = await stagedUnder(
      V2,
      V2,
      (client) => client.acceptAll(),
      (client) => client.savePreferences(["analytics", "sharing"]),
    );
    const baseline = readCookie(cookie(current.staged), V2, { now: readAt });
    const server = readCookie(cookie(carried.staged), V2, {
      history: historyOf(V2),
      now: readAt,
    });

    expect(baseline).toMatchObject({
      permittedPurposeIds: [],
      prompt: true,
      status: "expired",
    });
    expect(server).toMatchObject({
      decidedAt: carried.record.decidedAt,
      expiresAt: carried.record.expiresAt,
      method: carried.record.method,
      permittedPurposeIds: baseline.permittedPurposeIds,
      policyVersion: carried.record.policyVersion,
      prompt: baseline.prompt,
      status: baseline.status,
    });
    expect(carried.record.policyVersion).toBe("policy-1");
  });

  it("keeps a withdrawn earlier decision withdrawn", async () => {
    const withdraw = async (client: OpenCookie) => {
      const accepted = await client.acceptAll();
      if (accepted.outcome !== "committed") {
        throw new Error("Browser did not store the grant.");
      }
      return client.withdrawConsent();
    };
    const carried = await stagedUnder(V1, V2, withdraw, (client) =>
      client.acceptAll(),
    );
    const current = await stagedUnder(V2, V2, withdraw, (client) =>
      client.acceptAll(),
    );
    const baseline = readCookie(cookie(current.staged), V2);
    const server = readCookie(cookie(carried.staged), V2, {
      history: historyOf(V2),
    });

    expect(baseline).toMatchObject({
      permittedPurposeIds: [],
      prompt: false,
      status: "withdrawn",
    });
    expect(server).toMatchObject({
      decidedAt: carried.record.decidedAt,
      expiresAt: carried.record.expiresAt,
      method: carried.record.method,
      permittedPurposeIds: baseline.permittedPurposeIds,
      policyVersion: carried.record.policyVersion,
      prompt: baseline.prompt,
      status: baseline.status,
    });
    expect(carried.record).toMatchObject({
      method: "withdrawal",
      policyVersion: "policy-1",
    });
  });
});

describe("choices and records the history does not carry forward", () => {
  const NOTHING = {
    permittedPurposeIds: [],
    prompt: true,
    reason: "invalid-record",
    status: "invalid",
  } as const;

  it("reads a pending candidate from outside the history as an invalid record", async () => {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const { staged } = await stageChoice(
      state,
      V2,
      (client) => client.savePreferences(["analytics", "sharing"]),
      NOW,
      { history: [V2.snapshot, V1.snapshot] },
    );
    const pending = staged.pendingGrant;
    if (pending?.kind !== "decision") {
      throw new Error("The staged cookie has no pending choice.");
    }
    const foreign: PersistedConsentState = {
      ...staged,
      pendingGrant: {
        ...pending,
        candidate: { ...pending.candidate, policyVersion: "policy-missing" },
      },
    };

    expect(readCookie(cookie(foreign), V2, { history: historyOf(V2) })).toEqual(
      NOTHING,
    );
  });

  it("restricts a choice still being stored the way the tab does", async () => {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const { browser, result, staged } = await stageChoice(
      state,
      V2,
      (client) =>
        client.savePreferences([
          "analytics",
          "sharing",
          "advertising",
          "functional",
        ]),
      NOW,
      {
        history: [V2.snapshot, V1.snapshot],
        restrictions: gpcSignal(["sharing"]),
      },
    );

    expect(result.outcome).toBe("pending");
    expect(browser.permittedPurposeIds).toEqual(["analytics"]);
    expect(
      readCookie(cookie(staged), V2, {
        gpcPurposeIds: ["sharing"],
        history: historyOf(V2),
      }),
    ).toMatchObject({
      permittedPurposeIds: browser.permittedPurposeIds,
      prompt: browser.prompt,
    });
  });

  it("reads an earlier record that no longer fits its policy as an invalid record", async () => {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const record = recordOf(state);
    const broken: PersistedConsentState = {
      ...state,
      record: withoutPurpose(record, "advertising"),
    };

    expect(readCookie(cookie(broken), V2)).toEqual({
      permittedPurposeIds: [],
      prompt: true,
      reason: "policy-identity-mismatch",
      status: "invalid",
    });
    expect(readCookie(cookie(broken), V2, { history: historyOf(V2) })).toEqual(
      NOTHING,
    );
  });

  it("reads that broken record as invalid while a choice is still being stored", async () => {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const { staged } = await stageChoice(
      state,
      V2,
      (client) => client.savePreferences(["analytics"]),
      NOW,
      { history: [V2.snapshot, V1.snapshot] },
    );
    const broken: PersistedConsentState = {
      ...staged,
      record: withoutPurpose(recordOf(staged), "advertising"),
    };

    expect(readCookie(cookie(broken), V2)).toEqual({
      permittedPurposeIds: [],
      prompt: true,
      reason: "policy-identity-mismatch",
      status: "invalid",
    });
    expect(readCookie(cookie(broken), V2, { history: historyOf(V2) })).toEqual(
      NOTHING,
    );
  });

  it("reads a choice staged by a tab still on the earlier policy as an invalid record", async () => {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const { result, staged } = await stageChoice(state, V1, (client) =>
      client.savePreferences(["analytics", "sharing"]),
    );
    const pending = staged.pendingGrant;

    expect(result.outcome).toBe("pending");
    expect(pending?.kind).toBe("decision");
    if (pending?.kind === "decision") {
      expect(pending.candidate.policyVersion).toBe("policy-1");
    }
    expect(readCookie(cookie(staged), V2, { history: historyOf(V2) })).toEqual(
      NOTHING,
    );
  });
});

describe("a history with more than one earlier policy", () => {
  it("reads a v1 accept-all as the browser does", async () => {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const tab = await load(state, V3, NOW, { history: V3_SNAPSHOTS });
    const record = recordOf(state);
    const browser = shown(tab.client);

    expect(record).toMatchObject({
      method: "accept-all",
      policyVersion: "policy-1",
    });
    expect(browser).toEqual({
      permittedPurposeIds: ["analytics", "sharing"],
      prompt: true,
    });
    expectActiveDecision(
      readCookie(cookie(state), V3, { history: V3_HISTORY }),
      browser,
      record,
    );
  });

  it("reads a v2 decision as the browser does", async () => {
    const state = await decideOn(V2, (client) => client.acceptAll());
    const tab = await load(state, V3, NOW, { history: V3_SNAPSHOTS });
    const record = recordOf(state);
    const browser = shown(tab.client);

    expect(record.policyVersion).toBe("policy-2");
    expectActiveDecision(
      readCookie(cookie(state), V3, { history: V3_HISTORY }),
      browser,
      record,
    );
  });

  it("permits what a v3 tab keeps of a choice still being stored over a v1 accept-all", async () => {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const { browser, result, staged } = await stageChoice(
      state,
      V3,
      (client) =>
        client.savePreferences([
          "analytics",
          "sharing",
          "advertising",
          "functional",
          "personalization",
        ]),
      NOW,
      { history: V3_SNAPSHOTS },
    );

    expect(result.outcome).toBe("pending");
    expect(browser).toEqual({
      permittedPurposeIds: ["analytics", "sharing"],
      prompt: false,
    });
    const server = readCookie(cookie(staged), V3, { history: V3_HISTORY });
    expect(server.permittedPurposeIds).toEqual(browser.permittedPurposeIds);
    expect(server.prompt).toBe(browser.prompt);
  });
});

describe("the status of a choice still being stored over a live earlier decision", () => {
  async function pendingOver(version: Catalogue) {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const staged = await stageChoice(
      state,
      version,
      (client) => client.savePreferences(["analytics", "sharing"]),
      NOW,
      { history: [version.snapshot, V1.snapshot] },
    );
    expect(staged.result.outcome).toBe("pending");
    return { record: recordOf(state), staged: staged.staged };
  }

  it("stays active under a change that asks again", async () => {
    const { record, staged } = await pendingOver(V2);

    expect(
      readCookie(cookie(staged), V2, { history: historyOf(V2) }),
    ).toMatchObject({
      decidedAt: record.decidedAt,
      expiresAt: record.expiresAt,
      method: record.method,
      policyVersion: record.policyVersion,
      status: "active",
    });
  });

  it("stays active under a change that leaves the decision current", async () => {
    const { record, staged } = await pendingOver(V2R);

    expect(
      readCookie(cookie(staged), V2R, { history: historyOf(V2R) }),
    ).toMatchObject({
      decidedAt: record.decidedAt,
      expiresAt: record.expiresAt,
      method: record.method,
      policyVersion: record.policyVersion,
      status: "active",
    });
  });
});

describe("a pending candidate that carries another history entry", () => {
  it("permits nothing the stored decision and the candidate do not both allow", async () => {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const { result, staged } = await stageChoice(
      state,
      V3,
      (client) => client.acceptAll(),
      NOW,
      { history: V3_SNAPSHOTS },
    );
    const pending = staged.pendingGrant;
    if (pending?.kind !== "decision") {
      throw new Error("The staged cookie has no pending choice.");
    }
    expect(result.outcome).toBe("pending");
    const v2 = installed(V2);
    const reidentified: PersistedConsentState = {
      ...staged,
      pendingGrant: {
        ...pending,
        candidate: {
          ...pending.candidate,
          catalogueDigest: v2.catalogueDigest,
          decisionSurfaceDigest: v2.decisionSurfaceDigest,
          policyVersion: v2.policyVersion,
        },
      },
    };
    const alone = readCookie(cookie(state), V3, { history: V3_HISTORY });
    const server = readCookie(cookie(reidentified), V3, {
      history: V3_HISTORY,
    });
    const granted = Object.keys(pending.candidate.decisions).filter(
      (purposeId) => pending.candidate.decisions[purposeId] === "granted",
    );

    expect(alone.permittedPurposeIds).toEqual(
      expect.arrayContaining([...server.permittedPurposeIds]),
    );
    expect(granted).toEqual(
      expect.arrayContaining([...server.permittedPurposeIds]),
    );
    expect(server).toEqual({
      permittedPurposeIds: [],
      prompt: true,
      reason: "invalid-record",
      status: "invalid",
    });
  });
});
