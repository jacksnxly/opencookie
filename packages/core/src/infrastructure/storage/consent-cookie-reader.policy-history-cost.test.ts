import { describe, expect, it, vi } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
  type PolicySnapshot,
} from "../../domain.js";
import {
  createOpenCookie,
  type DecisionStore,
  type OpenCookie,
  type PersistedConsentState,
} from "../../index.js";
import { projectConsentRuntimeStateWith } from "../../application/runtime/project-consent-runtime-kernel.js";
import {
  createConsentCookieReader,
  type InstalledOpenCookiePolicy,
} from "../../server.js";

vi.mock(
  import("../../application/runtime/project-consent-runtime-kernel.js"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      projectConsentRuntimeStateWith: vi.fn(
        actual.projectConsentRuntimeStateWith,
      ),
    };
  },
);

// The reader already checked the whole history when it was created. A read
// projects with the installed policy and the stored record's own entry.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const DURATION = 180 * DAY;
const project = vi.mocked(projectConsentRuntimeStateWith);

const purpose = (id: string): PolicyPurposeDefinition => ({
  dataCategoryIds: ["usage-event"],
  ...(id === "sharing" ? { dependsOn: ["analytics"] } : {}),
  disclosure:
    id === "advertising"
      ? "Advertising disclosure, revised."
      : `${id} disclosure.`,
  id,
  label: id,
  operationIds: ["aggregate-measurement"],
  providerIds: ["site-operator"],
  recipientIds: ["site-operator"],
  retentionIds: ["session"],
});

function catalogue(policyVersion: string, functional: boolean) {
  const purposes = [
    purpose("analytics"),
    purpose("sharing"),
    {
      ...purpose("advertising"),
      disclosure: functional
        ? "Advertising disclosure, revised."
        : "Advertising disclosure.",
    },
    ...(functional ? [purpose("functional")] : []),
  ];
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

const V1 = catalogue("policy-1", false);
const V2 = catalogue("policy-2", true);

function installed(
  version: ReturnType<typeof catalogue>,
): InstalledOpenCookiePolicy {
  return {
    catalogueDigest: version.snapshot.catalogueDigest,
    catalogueRevision: version.snapshot.catalogueRevision,
    decisionSurfaceDigest: version.snapshot.decisionSurfaceDigest,
    policy: version.policy,
    policyVersion: version.snapshot.policyVersion,
  };
}

function samePolicy(policyVersion: string): InstalledOpenCookiePolicy {
  const snapshot = createPolicySnapshot({
    catalogueRevision: V1.snapshot.catalogueRevision,
    policy: V1.snapshot.policy,
    policyVersion,
  });
  return {
    catalogueDigest: snapshot.catalogueDigest,
    catalogueRevision: snapshot.catalogueRevision,
    decisionSurfaceDigest: snapshot.decisionSurfaceDigest,
    policy: V1.policy,
    policyVersion,
  };
}

const LONG_HISTORY = [
  installed(V2),
  installed(V1),
  ...Array.from({ length: 30 }, (_entry, index) =>
    samePolicy(`policy-extra-${String(index)}`),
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

function open(
  version: ReturnType<typeof catalogue>,
  store: DecisionStore,
  history?: readonly PolicySnapshot[],
) {
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: DURATION,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => NOW,
    ...(history === undefined ? {} : { policyHistory: history }),
    policySnapshot: version.snapshot,
    resourcePolicy: version.resourcePolicy,
    store,
  });
}

async function v1AcceptAll() {
  const jar = memoryStore();
  const client = open(V1, jar.store);
  await client.initialize();
  const result = await client.acceptAll();
  if (result.outcome !== "committed") {
    throw new Error(`Browser did not store the decision (${result.outcome}).`);
  }
  const state = jar.writes.at(-1);
  if (state?.record === undefined)
    throw new Error("Browser stored no decision.");
  return state;
}

async function stageOnV2(stored: PersistedConsentState) {
  const jar = memoryStore(structuredClone(stored));
  const client: OpenCookie = open(V2, jar.store, [V2.snapshot, V1.snapshot]);
  await client.initialize();
  const before = jar.writes.length;
  jar.holdSaves();
  const result = await client.savePreferences(["analytics", "sharing"]);
  const staged = jar.writes[before];
  if (result.outcome !== "pending" || staged === undefined) {
    throw new Error("The choice did not stay pending.");
  }
  return staged;
}

function read(header: string, history: readonly InstalledOpenCookiePolicy[]) {
  return createConsentCookieReader({
    installedPolicy: installed(V2),
    policyHistory: history,
  }).read(header, { now: NOW });
}

function histories() {
  return project.mock.calls.map(([input]) => input.policyHistory);
}

describe("the history a read projects with", () => {
  it("projects a v1 decision with the installed policy and that entry", async () => {
    const header = cookie(await v1AcceptAll());
    const short = [installed(V2), installed(V1)];
    project.mockClear();
    const wide = read(header, LONG_HISTORY);
    const seen = histories();

    expect(seen.length).toBeGreaterThan(0);
    for (const history of seen) {
      expect(history?.map((entry) => entry.policyVersion)).toEqual([
        "policy-2",
        "policy-1",
      ]);
    }
    expect(wide).toEqual(read(header, short));
  });

  it("projects a choice still being stored with at most those two entries", async () => {
    const staged = cookie(await stageOnV2(await v1AcceptAll()));
    const short = [installed(V2), installed(V1)];
    project.mockClear();
    const wide = read(staged, LONG_HISTORY);
    const seen = histories();

    expect(seen.length).toBeGreaterThan(0);
    for (const history of seen) {
      const versions = history?.map((entry) => entry.policyVersion) ?? [];
      expect(versions.length).toBeLessThanOrEqual(2);
      expect(
        versions.every(
          (version) => version === "policy-2" || version === "policy-1",
        ),
      ).toBe(true);
    }
    expect(wide).toEqual(read(staged, short));
  });
});
