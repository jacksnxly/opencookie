import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  defineResourcePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import {
  createPolicySnapshot,
  definePolicy,
} from "../../domain/policy-catalogue/index.js";
import {
  createOpenCookie,
  type DecisionStore,
  type PersistedConsentState,
} from "../../index.js";
import {
  createConsentCookieReader,
  type ConsentCookieReadResult,
  type ConsentCookieReader,
  type InstalledOpenCookiePolicy,
} from "../../server.js";

vi.mock(
  import("../../domain/policy-catalogue/index.js"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      createPolicySnapshot: vi.fn(actual.createPolicySnapshot),
      definePolicy: vi.fn(actual.definePolicy),
    };
  },
);

const definePolicyMock = vi.mocked(definePolicy);
const createPolicySnapshotMock = vi.mocked(createPolicySnapshot);

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const DURATION = 180 * DAY;
const LATER = NOW + DURATION + DAY;

function purpose(
  id: string,
  extra?: {
    readonly dependsOn?: readonly string[];
    readonly disclosure?: string;
  },
): PolicyPurposeDefinition {
  return {
    dataCategoryIds: ["usage-event"],
    ...(extra?.dependsOn === undefined ? {} : { dependsOn: extra.dependsOn }),
    disclosure: extra?.disclosure ?? `${id} disclosure.`,
    id,
    label: id,
    operationIds: ["aggregate-measurement"],
    providerIds: ["site-operator"],
    recipientIds: ["site-operator"],
    retentionIds: ["session"],
  };
}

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

const V1 = catalogue("policy-1", [
  purpose("analytics"),
  purpose("sharing", { dependsOn: ["analytics"] }),
  purpose("advertising"),
]);
const V2 = catalogue("policy-2", [
  purpose("analytics"),
  purpose("sharing", { dependsOn: ["analytics"] }),
  purpose("advertising", {
    disclosure: "Advertising disclosure, revised.",
  }),
  purpose("functional"),
]);
const WIDE = catalogue(
  "policy-wide",
  Array.from({ length: 100 }, (_unused, index) =>
    purpose(`purpose-${String(index)}`),
  ),
);

function installed(
  version: ReturnType<typeof catalogue>,
  policyVersion?: string,
): InstalledOpenCookiePolicy {
  const snapshot =
    policyVersion === undefined
      ? version.snapshot
      : createPolicySnapshot({
          catalogueRevision: version.snapshot.catalogueRevision,
          policy: version.snapshot.policy,
          policyVersion,
        });
  return {
    catalogueDigest: snapshot.catalogueDigest,
    catalogueRevision: snapshot.catalogueRevision,
    decisionSurfaceDigest: snapshot.decisionSurfaceDigest,
    policy: version.policy,
    policyVersion: snapshot.policyVersion,
  };
}

const LONG_HISTORY = [
  installed(V2),
  installed(V1),
  ...Array.from({ length: 30 }, (_unused, index) =>
    installed(V1, `policy-extra-${String(index)}`),
  ),
];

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
    hold: () => {
      acceptsSaves = false;
    },
    store,
    writes,
  };
}

function header(state: PersistedConsentState): string {
  return `opencookie-consent=${encodeURIComponent(
    JSON.stringify({ ...state, schemaVersion: 1 }),
  )}`;
}

function browser(
  version: ReturnType<typeof catalogue>,
  store: DecisionStore,
  history?: readonly ReturnType<typeof catalogue>[],
) {
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: DURATION,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
    ...(history === undefined
      ? {}
      : { policyHistory: history.map((entry) => entry.snapshot) }),
    policySnapshot: version.snapshot,
    resourcePolicy: version.resourcePolicy,
    store,
  });
}

async function acceptedOn(version: ReturnType<typeof catalogue>) {
  const jar = memoryStore();
  const client = browser(version, jar.store);
  await client.initialize();
  const result = await client.acceptAll();
  if (result.outcome !== "committed") {
    throw new Error(`Browser did not store the decision (${result.outcome}).`);
  }
  const state = jar.writes.at(-1);
  if (state?.record === undefined) {
    throw new Error("Browser stored no decision.");
  }
  return state;
}

async function withdrawnOn(version: ReturnType<typeof catalogue>) {
  const jar = memoryStore();
  const client = browser(version, jar.store);
  await client.initialize();
  const accepted = await client.acceptAll();
  if (accepted.outcome !== "committed") {
    throw new Error(
      `Browser did not store the decision (${accepted.outcome}).`,
    );
  }
  const withdrawn = await client.withdrawConsent();
  if (withdrawn.outcome !== "committed") {
    throw new Error(
      `Browser did not store the withdrawal (${withdrawn.outcome}).`,
    );
  }
  const state = jar.writes.at(-1);
  if (state?.record?.method !== "withdrawal") {
    throw new Error("Browser stored no withdrawal.");
  }
  return state;
}

async function pendingOnV2(stored: PersistedConsentState) {
  const jar = memoryStore(structuredClone(stored));
  const client = browser(V2, jar.store, [V2, V1]);
  await client.initialize();
  const before = jar.writes.length;
  jar.hold();
  const result = await client.savePreferences(["analytics", "sharing"]);
  if (result.outcome !== "pending") {
    throw new Error(`The choice did not stay pending (${result.outcome}).`);
  }
  const staged = jar.writes[before];
  if (staged === undefined) {
    throw new Error("The choice did not stay pending.");
  }
  return staged;
}

const current = createConsentCookieReader({
  installedPolicy: installed(V2),
});
const history2 = createConsentCookieReader({
  installedPolicy: installed(V2),
  policyHistory: [installed(V2), installed(V1)],
});
const history32 = createConsentCookieReader({
  installedPolicy: installed(V2),
  policyHistory: LONG_HISTORY,
});
const wide = createConsentCookieReader({
  installedPolicy: installed(WIDE),
});
const optOut = createConsentCookieReader({
  globalPrivacyControl: {
    purposeIds: ["analytics", "sharing", "advertising", "functional"],
  },
  installedPolicy: installed(V2),
  regionProfile: {
    optOutPurposeIds: ["analytics"],
    optOutRegions: ["US"],
  },
});

function read(
  reader: ConsentCookieReader,
  cookieHeader: string | undefined,
  options: { readonly now?: number; readonly region?: string } = {},
): ConsentCookieReadResult {
  return reader.read(cookieHeader, { now: NOW, ...options });
}

interface ReadCase {
  readonly expected: ConsentCookieReadResult;
  readonly name: string;
  readonly read: () => ConsentCookieReadResult;
}

const WIDE_PURPOSES = Array.from(
  { length: 100 },
  (_unused, index) => `purpose-${String(index)}`,
).sort();

describe("a server read of a consent cookie", () => {
  const cookies = {
    pending: "",
    pendingCurrent: "",
    v1: "",
    v2: "",
    wide: "",
    withdrawnV1: "",
    withdrawnV2: "",
  };

  beforeAll(async () => {
    cookies.v1 = header(await acceptedOn(V1));
    cookies.v2 = header(await acceptedOn(V2));
    cookies.pending = header(await pendingOnV2(await acceptedOn(V1)));
    cookies.pendingCurrent = header(await pendingOnV2(await acceptedOn(V2)));
    cookies.withdrawnV1 = header(await withdrawnOn(V1));
    cookies.withdrawnV2 = header(await withdrawnOn(V2));
    cookies.wide = header(await acceptedOn(WIDE));
  });

  const cases: ReadCase[] = [
    {
      expected: {
        permittedPurposeIds: [],
        prompt: true,
        status: "first-visit",
      },
      name: "1 current, no cookie",
      read: () => read(current, undefined),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: [
          "advertising",
          "analytics",
          "functional",
          "sharing",
        ],
        policyVersion: "policy-2",
        prompt: false,
        status: "active",
      },
      name: "2 current, v2 accept-all",
      read: () => read(current, cookies.v2),
    },
    {
      expected: {
        permittedPurposeIds: [],
        prompt: true,
        reason: "policy-identity-mismatch",
        status: "invalid",
      },
      name: "3 current, v1 accept-all",
      read: () => read(current, cookies.v1),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: ["analytics", "sharing"],
        policyVersion: "policy-2",
        prompt: false,
        status: "active",
      },
      name: "4 current, pending on v2 over v2",
      read: () => read(current, cookies.pendingCurrent),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: [],
        policyVersion: "policy-2",
        prompt: true,
        status: "expired",
      },
      name: "5 current, v2 accept-all at LATER",
      read: () => read(current, cookies.v2, { now: LATER }),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "withdrawal",
        permittedPurposeIds: [],
        policyVersion: "policy-2",
        prompt: false,
        status: "withdrawn",
      },
      name: "6 current, v2 withdrawn",
      read: () => read(current, cookies.withdrawnV2),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: ["analytics", "sharing"],
        policyVersion: "policy-1",
        prompt: true,
        status: "active",
      },
      name: "7 history2, v1 accept-all",
      read: () => read(history2, cookies.v1),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: ["analytics", "sharing"],
        policyVersion: "policy-1",
        prompt: false,
        status: "active",
      },
      name: "8 history2, pending on v2 over v1",
      read: () => read(history2, cookies.pending),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: [],
        policyVersion: "policy-1",
        prompt: true,
        status: "expired",
      },
      name: "9 history2, v1 accept-all at LATER",
      read: () => read(history2, cookies.v1, { now: LATER }),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "withdrawal",
        permittedPurposeIds: [],
        policyVersion: "policy-1",
        prompt: false,
        status: "withdrawn",
      },
      name: "10 history2, v1 withdrawn",
      read: () => read(history2, cookies.withdrawnV1),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: ["analytics", "sharing"],
        policyVersion: "policy-1",
        prompt: true,
        status: "active",
      },
      name: "11 history32, v1 accept-all",
      read: () => read(history32, cookies.v1),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: ["analytics", "sharing"],
        policyVersion: "policy-1",
        prompt: false,
        status: "active",
      },
      name: "12 history32, pending on v2 over v1",
      read: () => read(history32, cookies.pending),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: WIDE_PURPOSES,
        policyVersion: "policy-wide",
        prompt: false,
        status: "active",
      },
      name: "13 wide, wide accept-all",
      read: () => read(wide, cookies.wide),
    },
    {
      expected: {
        permittedPurposeIds: ["analytics"],
        prompt: false,
        status: "first-visit",
      },
      name: "14 optOut, no cookie in US-CA",
      read: () => read(optOut, undefined, { region: "US-CA" }),
    },
    {
      expected: {
        decidedAt: 1_800_000_000_000,
        expiresAt: 1_815_552_000_000,
        method: "accept-all",
        permittedPurposeIds: [
          "advertising",
          "analytics",
          "functional",
          "sharing",
        ],
        policyVersion: "policy-2",
        prompt: false,
        status: "active",
      },
      name: "15 optOut, v2 accept-all in US-CA",
      read: () => read(optOut, cookies.v2, { region: "US-CA" }),
    },
  ];

  describe("does no policy work", () => {
    it.each(cases)("$name", ({ read: readCase }) => {
      definePolicyMock.mockClear();
      createPolicySnapshotMock.mockClear();
      readCase();
      expect([
        definePolicyMock.mock.calls.length,
        createPolicySnapshotMock.mock.calls.length,
      ]).toEqual([0, 0]);
    });
  });

  describe("returns the measured result", () => {
    it.each(cases)("$name", ({ expected, read: readCase }) => {
      expect(readCase()).toEqual(expected);
    });
  });
});
