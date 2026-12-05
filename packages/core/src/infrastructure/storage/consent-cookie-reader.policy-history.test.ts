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
  type ConsentCookieReaderOptions,
  type InstalledOpenCookiePolicy,
} from "../../server.js";

// A browser given policyHistory carries an unaffected decision across a policy
// change. The reader is given the same history and the cookie that browser
// stored, and must permit the same purposes and ask again the same way. Every
// stored state below is one a real browser wrote to a memory store.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const DURATION = 180 * DAY;
const DECIDED_EARLY = NOW - 200 * DAY;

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

function purposes(advertisingDisclosure: string, functional: boolean) {
  return [
    purpose("analytics"),
    purpose("sharing", { dependsOn: ["analytics"] }),
    purpose("advertising", { disclosure: advertisingDisclosure }),
    ...(functional ? [purpose("functional")] : []),
  ];
}

function catalogue(
  policyVersion: string,
  advertisingDisclosure: string,
  functional: boolean,
) {
  const policy: PolicyDefinition = {
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: purposes(advertisingDisclosure, functional),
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

// v1: analytics, sharing (depends on analytics), advertising.
// v2: the same, with advertising's disclosure changed and functional added.
const V1 = catalogue("policy-1", "Advertising disclosure.", false);
const V2 = catalogue("policy-2", "Advertising disclosure, revised.", true);
const V0 = catalogue("policy-0", "Advertising disclosure.", false);

function installed(version: Catalogue): InstalledOpenCookiePolicy {
  return {
    catalogueDigest: version.snapshot.catalogueDigest,
    catalogueRevision: version.snapshot.catalogueRevision,
    decisionSurfaceDigest: version.snapshot.decisionSurfaceDigest,
    policy: version.policy,
    policyVersion: version.snapshot.policyVersion,
  };
}

const INSTALLED_V1 = installed(V1);
const INSTALLED_V2 = installed(V2);
const INSTALLED_HISTORY = [INSTALLED_V2, INSTALLED_V1];

// policyHistory is not on the reader yet. The intersection lets these tests
// name it, and stays valid once ConsentCookieReaderOptions declares it.
type ReaderOptions = ConsentCookieReaderOptions & {
  readonly policyHistory?: readonly InstalledOpenCookiePolicy[];
};

function createReader(options: ReaderOptions) {
  return createConsentCookieReader(options);
}

function createUnchecked(options: object) {
  return createConsentCookieReader(options as ConsentCookieReaderOptions);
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
    state: () => state,
    store,
    writes,
  };
}

/** What the cookie store writes: the JSON envelope, URI-encoded. */
function cookie(state: PersistedConsentState): string {
  return `opencookie-consent=${encodeURIComponent(
    JSON.stringify({ ...state, schemaVersion: 1 }),
  )}`;
}

/** navigator.globalPrivacyControl, resolved the way the browser option is. */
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
  const state = jar.state();
  if (state?.record === undefined) {
    throw new Error("Browser stored no decision.");
  }
  return state;
}

async function load(
  state: PersistedConsentState,
  options?: {
    readonly now?: number | undefined;
    readonly restrictions?: ProcessingRestrictionSet | undefined;
    readonly withHistory?: boolean | undefined;
  },
) {
  const kept = structuredClone(state);
  const jar = memoryStore(structuredClone(state));
  const client = open(V2, jar.store, options?.now ?? NOW, {
    ...(options?.withHistory === false
      ? {}
      : { history: [V2.snapshot, V1.snapshot] }),
    ...(options?.restrictions === undefined
      ? {}
      : { restrictions: options.restrictions }),
  });
  await client.initialize();
  expect(client.getSnapshot().readiness).toBe("ready");
  // An expired record is deleted after the read. The cookie under test is the
  // one that read saw.
  const held = jar.state() ?? kept;
  return { client, held, jar };
}

function recordOf(state: PersistedConsentState): PersistedDecisionRecord {
  if (state.record === undefined) {
    throw new Error("Stored state has no decision record.");
  }
  return state.record;
}

function readCookie(
  header: string,
  options?: {
    readonly gpc?: boolean;
    readonly history?: readonly InstalledOpenCookiePolicy[];
  },
) {
  return createReader({
    ...(options?.gpc === true
      ? { globalPrivacyControl: { purposeIds: ["analytics"] } }
      : {}),
    installedPolicy: INSTALLED_V2,
    ...(options?.history === undefined
      ? {}
      : { policyHistory: options.history }),
  }).read(header, {
    now: NOW,
    ...(options?.gpc === true ? { secGpc: "1" } : {}),
  });
}

async function carried(
  version: Catalogue,
  choose: (client: OpenCookie) => Promise<{ readonly outcome: string }>,
  options?: {
    readonly decidedAt?: number;
    readonly restrictions?: ProcessingRestrictionSet;
    readonly withHistory?: boolean;
  },
) {
  const state = await decideOn(version, choose, options?.decidedAt ?? NOW);
  const tab = await load(state, {
    restrictions: options?.restrictions,
    withHistory: options?.withHistory,
  });
  const record = recordOf(tab.held);
  return { browser: shown(tab.client), header: cookie(tab.held), record };
}

describe("a decision stored under an earlier policy version", () => {
  it("reads an accept-all as the browser does", async () => {
    const { browser, header, record } = await carried(V1, (client) =>
      client.acceptAll(),
    );

    expect(browser).toEqual({
      permittedPurposeIds: ["analytics", "sharing"],
      prompt: true,
    });
    expect(record).toMatchObject({
      method: "accept-all",
      policyVersion: "policy-1",
    });
    expect(readCookie(header, { history: INSTALLED_HISTORY })).toEqual({
      decidedAt: record.decidedAt,
      expiresAt: record.expiresAt,
      method: record.method,
      permittedPurposeIds: browser.permittedPurposeIds,
      policyVersion: record.policyVersion,
      prompt: browser.prompt,
      status: "active",
    });
  });

  it("reads a granular analytics grant as the browser does", async () => {
    const { browser, header, record } = await carried(V1, (client) =>
      client.savePreferences(["analytics"]),
    );

    expect(browser).toEqual({
      permittedPurposeIds: ["analytics"],
      prompt: true,
    });
    expect(readCookie(header, { history: INSTALLED_HISTORY })).toEqual({
      decidedAt: record.decidedAt,
      expiresAt: record.expiresAt,
      method: record.method,
      permittedPurposeIds: browser.permittedPurposeIds,
      policyVersion: record.policyVersion,
      prompt: browser.prompt,
      status: "active",
    });
  });

  it("reads a reject-all as the browser does", async () => {
    const { browser, header, record } = await carried(V1, (client) =>
      client.rejectAll(),
    );

    expect(browser).toEqual({ permittedPurposeIds: [], prompt: true });
    expect(record.method).toBe("reject-all");
    expect(readCookie(header, { history: INSTALLED_HISTORY })).toEqual({
      decidedAt: record.decidedAt,
      expiresAt: record.expiresAt,
      method: record.method,
      permittedPurposeIds: browser.permittedPurposeIds,
      policyVersion: record.policyVersion,
      prompt: browser.prompt,
      status: "active",
    });
  });

  it("reads a withdrawal as the browser does", async () => {
    const { browser, header, record } = await carried(V1, async (client) => {
      const accepted = await client.acceptAll();
      if (accepted.outcome !== "committed") {
        throw new Error("Browser did not store the grant.");
      }
      return client.withdrawConsent();
    });

    expect(browser).toEqual({ permittedPurposeIds: [], prompt: false });
    expect(record.method).toBe("withdrawal");
    expect(readCookie(header, { history: INSTALLED_HISTORY })).toEqual({
      decidedAt: record.decidedAt,
      expiresAt: record.expiresAt,
      method: record.method,
      permittedPurposeIds: browser.permittedPurposeIds,
      policyVersion: record.policyVersion,
      prompt: browser.prompt,
      status: "withdrawn",
    });
  });

  it("reads an expired decision as the browser does", async () => {
    const { browser, header, record } = await carried(
      V1,
      (client) => client.acceptAll(),
      { decidedAt: DECIDED_EARLY },
    );

    expect(browser).toEqual({ permittedPurposeIds: [], prompt: true });
    expect(record.method).toBe("accept-all");
    expect(readCookie(header, { history: INSTALLED_HISTORY })).toEqual({
      decidedAt: record.decidedAt,
      expiresAt: record.expiresAt,
      method: record.method,
      permittedPurposeIds: browser.permittedPurposeIds,
      policyVersion: record.policyVersion,
      prompt: browser.prompt,
      status: "expired",
    });
  });

  it("reads an accept-all under Global Privacy Control as the browser does", async () => {
    const { browser, header, record } = await carried(
      V1,
      (client) => client.acceptAll(),
      { restrictions: gpcSignal(["analytics"]) },
    );

    expect(browser).toEqual({ permittedPurposeIds: [], prompt: true });
    expect(
      readCookie(header, { gpc: true, history: INSTALLED_HISTORY }),
    ).toEqual({
      decidedAt: record.decidedAt,
      expiresAt: record.expiresAt,
      method: record.method,
      permittedPurposeIds: browser.permittedPurposeIds,
      policyVersion: record.policyVersion,
      prompt: browser.prompt,
      status: "active",
    });
  });

  it("accepts the browser's policy snapshots as its history", async () => {
    const { browser, header, record } = await carried(V1, (client) =>
      client.acceptAll(),
    );

    expect(browser).toEqual({
      permittedPurposeIds: ["analytics", "sharing"],
      prompt: true,
    });
    expect(readCookie(header, { history: [V2.snapshot, V1.snapshot] })).toEqual(
      {
        decidedAt: record.decidedAt,
        expiresAt: record.expiresAt,
        method: record.method,
        permittedPurposeIds: browser.permittedPurposeIds,
        policyVersion: record.policyVersion,
        prompt: browser.prompt,
        status: "active",
      },
    );
  });
});

describe("a choice the browser is still storing over an earlier decision", () => {
  // The save fails, and so does the clear that would drop the earlier record.
  // The tab keeps what that record and the choice both still grant. The reader
  // is given the cookie the tab staged.
  async function choiceStillStoring(granted: readonly string[]) {
    const state = await decideOn(V1, (client) => client.acceptAll());
    const tab = await load(state);
    const before = tab.jar.writes.length;
    tab.jar.holdSaves();
    const result = await tab.client.savePreferences(granted);
    const staged = tab.jar.writes[before];
    if (staged === undefined) throw new Error("The choice staged no cookie.");
    return { browser: shown(tab.client), result, staged };
  }

  it("keeps analytics when the choice grants analytics and advertising", async () => {
    const { browser, result, staged } = await choiceStillStoring([
      "analytics",
      "advertising",
    ]);

    expect(result.outcome).toBe("pending");
    expect(staged.record?.policyVersion).toBe("policy-1");
    expect(staged.pendingGrant?.kind).toBe("decision");
    expect(browser).toEqual({
      permittedPurposeIds: ["analytics"],
      prompt: false,
    });
    const server = readCookie(cookie(staged), { history: INSTALLED_HISTORY });
    expect(server.permittedPurposeIds).toEqual(browser.permittedPurposeIds);
    expect(server.prompt).toBe(browser.prompt);
  });

  it("keeps analytics and sharing when the choice grants every purpose", async () => {
    const { browser, result, staged } = await choiceStillStoring([
      "analytics",
      "sharing",
      "advertising",
      "functional",
    ]);

    expect(result.outcome).toBe("pending");
    expect(staged.pendingGrant?.kind).toBe("decision");
    expect(browser).toEqual({
      permittedPurposeIds: ["analytics", "sharing"],
      prompt: false,
    });
    const server = readCookie(cookie(staged), { history: INSTALLED_HISTORY });
    expect(server.permittedPurposeIds).toEqual(browser.permittedPurposeIds);
    expect(server.prompt).toBe(browser.prompt);
  });

  it("keeps nothing when the choice grants nothing", async () => {
    const { browser, result, staged } = await choiceStillStoring([]);

    expect(result.outcome).toBe("degraded");
    expect(browser).toEqual({ permittedPurposeIds: [], prompt: false });
    const server = readCookie(cookie(staged), { history: INSTALLED_HISTORY });
    expect(server.permittedPurposeIds).toEqual(browser.permittedPurposeIds);
    expect(server.prompt).toBe(browser.prompt);
  });
});

describe("records the history does not carry", () => {
  it("reads an earlier decision as a mismatch when no history is given", async () => {
    const { browser, header } = await carried(
      V1,
      (client) => client.acceptAll(),
      { withHistory: false },
    );

    expect(browser).toEqual({ permittedPurposeIds: [], prompt: true });
    expect(readCookie(header)).toEqual({
      permittedPurposeIds: [],
      prompt: true,
      reason: "policy-identity-mismatch",
      status: "invalid",
    });
  });

  it("reads a version outside the history as a mismatch", async () => {
    const { header } = await carried(V0, (client) => client.acceptAll());

    expect(readCookie(header, { history: INSTALLED_HISTORY })).toEqual({
      permittedPurposeIds: [],
      prompt: true,
      reason: "policy-identity-mismatch",
      status: "invalid",
    });
  });

  it("reads a current decision the same with or without the history", async () => {
    const state = await decideOn(V2, (client) => client.acceptAll());
    const header = cookie(state);
    const browser = shown(
      await (async () => {
        const jar = memoryStore(structuredClone(state));
        const client = open(V2, jar.store, NOW);
        await client.initialize();
        return client;
      })(),
    );

    const withHistory = readCookie(header, { history: INSTALLED_HISTORY });
    const withoutHistory = readCookie(header);
    expect(withHistory).toEqual(withoutHistory);
    expect(withoutHistory).toMatchObject({
      method: "accept-all",
      permittedPurposeIds: browser.permittedPurposeIds,
      policyVersion: "policy-2",
      prompt: browser.prompt,
      status: "active",
    });
    expect(browser.permittedPurposeIds).toEqual([
      "advertising",
      "analytics",
      "functional",
      "sharing",
    ]);
  });
});

describe("creating a reader with a policy history", () => {
  it("rejects a history that is not an array", () => {
    expect(() =>
      createUnchecked({
        installedPolicy: INSTALLED_V2,
        policyHistory: "policy-1",
      }),
    ).toThrow(
      new TypeError(
        "The OpenCookie policy history must be an array of installed policies.",
      ),
    );
  });

  it("rejects an entry whose digests do not derive from its policy", () => {
    expect(() =>
      createUnchecked({
        installedPolicy: INSTALLED_V2,
        policyHistory: [
          INSTALLED_V2,
          {
            ...INSTALLED_V1,
            catalogueDigest: `${INSTALLED_V1.catalogueDigest}0`,
          },
        ],
      }),
    ).toThrow(
      new TypeError(
        "The OpenCookie policy history holds an invalid installed policy.",
      ),
    );
  });

  it("rejects a history that omits the installed policy", () => {
    expect(() =>
      createUnchecked({
        installedPolicy: INSTALLED_V2,
        policyHistory: [INSTALLED_V1],
      }),
    ).toThrow(
      new TypeError(
        "The OpenCookie policy history must include the installed policy.",
      ),
    );
  });

  it("rejects a history that lists a policy twice", () => {
    expect(() =>
      createUnchecked({
        installedPolicy: INSTALLED_V2,
        policyHistory: [INSTALLED_V2, INSTALLED_V1, INSTALLED_V2],
      }),
    ).toThrow(
      new TypeError("The OpenCookie policy history lists a policy twice."),
    );
  });
});
