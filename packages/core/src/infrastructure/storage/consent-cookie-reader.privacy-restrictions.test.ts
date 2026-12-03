import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "../../domain.js";
import {
  createOpenCookie,
  type DecisionStore,
  type PersistedConsentState,
  type ProcessingRestrictionSet,
  type RegionProfileOptions,
} from "../../index.js";
import {
  createConsentCookieReader,
  type ConsentCookieReadOptions,
  type ConsentCookieReaderOptions,
} from "../../server.js";

// The server reader takes the same per-visitor `privacyRestrictions` the
// browser runtime takes, with each read, so both restrict the same purposes.
// The set only restricts. A malformed one fails closed, and it cannot be
// combined with the reader's own `globalPrivacyControl`.

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

const purpose = (
  id: string,
  dependsOn?: readonly string[],
): PolicyPurposeDefinition => ({
  dataCategoryIds: ["usage-event"],
  ...(dependsOn === undefined ? {} : { dependsOn }),
  disclosure: `${id} disclosure.`,
  id,
  label: id,
  operationIds: ["aggregate-measurement"],
  providerIds: ["site-operator"],
  recipientIds: ["site-operator"],
  retentionIds: ["session"],
});

// "advertising-measurement" depends on "advertising".
const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "aggregate-measurement" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    purpose("analytics"),
    purpose("advertising"),
    purpose("advertising-measurement", ["advertising"]),
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "session" }],
};

const defined = definePolicy(POLICY);
if (!defined.ok) throw new Error("Test policy must be valid.");
const resources = defineResourcePolicy({
  policy: defined.policy,
  resources: [],
  services: [],
});
if (!resources.ok) throw new Error("Test resources must be valid.");
const SNAPSHOT = createPolicySnapshot({
  catalogueRevision: "catalogue-1",
  policy: defined.policy,
  policyVersion: "policy-1",
});
const INSTALLED = {
  catalogueDigest: SNAPSHOT.catalogueDigest,
  catalogueRevision: SNAPSHOT.catalogueRevision,
  decisionSurfaceDigest: SNAPSHOT.decisionSurfaceDigest,
  policy: POLICY,
  policyVersion: SNAPSHOT.policyVersion,
};

const ADVERTISING: ProcessingRestrictionSet = {
  purposeIds: ["advertising"],
  resourceIds: [],
  serviceIds: [],
  source: "gpc",
};
const EMPTY: ProcessingRestrictionSet = {
  purposeIds: [],
  resourceIds: [],
  serviceIds: [],
  source: "gpc",
};

const record = (overrides: Record<string, unknown> = {}) => ({
  catalogueDigest: INSTALLED.catalogueDigest,
  decidedAt: NOW - 1000,
  decisionSurfaceDigest: INSTALLED.decisionSurfaceDigest,
  decisions: {
    advertising: "granted",
    "advertising-measurement": "granted",
    analytics: "granted",
  },
  expiresAt: NOW + 180 * DAY,
  method: "accept-all",
  policyVersion: "policy-1",
  recordId: "record-1",
  revision: 1,
  ...overrides,
});

const cookie = (envelope: unknown) =>
  `opencookie-consent=${encodeURIComponent(JSON.stringify(envelope))}`;

const ACCEPT_ALL = { record: record(), schemaVersion: 1 };
const REFUSAL = {
  record: record({
    decisions: {
      advertising: "denied",
      "advertising-measurement": "denied",
      analytics: "denied",
    },
    method: "reject-all",
  }),
  schemaVersion: 1,
};
/** The reader's options, with values the types would refuse passed as given. */
const asReadOptions = (options: object) =>
  options as unknown as ConsentCookieReadOptions;

function storeHolding(envelope: {
  readonly pendingGrant?: unknown;
  readonly record?: unknown;
}): DecisionStore {
  const { pendingGrant, record } = envelope;
  const stored = {
    ...(pendingGrant === undefined ? {} : { pendingGrant }),
    ...(record === undefined ? {} : { record }),
  } as unknown as PersistedConsentState;
  return {
    clear: () => Promise.resolve(),
    clearIfCurrent: () => Promise.resolve("cleared" as const),
    compareAndSet: () => Promise.resolve({ status: "written" as const }),
    read: () => Promise.resolve({ state: stored, status: "stored" as const }),
  };
}

async function inTheBrowser(
  store: DecisionStore,
  now: number,
  extra: {
    readonly privacyRestrictions?: ProcessingRestrictionSet;
    readonly regionProfile?: RegionProfileOptions;
  },
) {
  let sequence = 0;
  const client = createOpenCookie({
    consentDurationMs: 180 * DAY,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => now,
    policySnapshot: SNAPSHOT,
    resourcePolicy: resources.ok
      ? resources.resourcePolicy
      : (undefined as never),
    store,
    ...extra,
  });
  await client.initialize();
  return client.getSnapshot().runtime.permittedPurposeIds;
}

function reader(extra: Partial<ConsentCookieReaderOptions> = {}) {
  return createConsentCookieReader({ installedPolicy: INSTALLED, ...extra });
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("the server reader and the browser given the same privacyRestrictions", () => {
  it.each([
    ["an accept-all cookie", ACCEPT_ALL, NOW, ["analytics"]],
    ["an expired decision", ACCEPT_ALL, NOW + 181 * DAY, []],
  ] as const)(
    "permit the same purposes for %s",
    async (_case, envelope, now, expected) => {
      const browser = await inTheBrowser(storeHolding(envelope), now, {
        privacyRestrictions: ADVERTISING,
      });
      const server = reader().read(cookie(envelope), {
        now,
        privacyRestrictions: ADVERTISING,
      }).permittedPurposeIds;

      expect(server).toEqual(browser);
      expect(server).toEqual(expected);
    },
  );
});

/** A store that keeps what is written, as a real one does. */
function writableStore(initial: unknown): {
  readonly state: () => unknown;
  readonly store: DecisionStore;
} {
  let state = initial as PersistedConsentState | null;
  return {
    state: () => state,
    store: {
      clear: () => Promise.resolve(),
      clearIfCurrent: () => Promise.resolve("cleared" as const),
      compareAndSet: (_expected, candidate) => {
        state = candidate;
        return Promise.resolve({ status: "written" as const });
      },
      read: () =>
        Promise.resolve(
          state === null
            ? { status: "missing" as const }
            : { state, status: "stored" as const },
        ),
    },
  };
}

describe("a choice the browser has not read back yet, under the same privacyRestrictions", () => {
  it("permits nothing while unconfirmed, and what the browser permits once confirmed", async () => {
    // The record grants advertising and its measurement; the unconfirmed
    // choice grants advertising and analytics, and drops the measurement.
    const unconfirmed = {
      pendingGrant: {
        candidate: record({
          decidedAt: NOW - 800,
          decisions: {
            advertising: "granted",
            "advertising-measurement": "denied",
            analytics: "granted",
          },
          method: "granular",
          revision: 2,
        }),
        kind: "decision",
        receiptOccurredAt: NOW - 700,
        transitionId: "transition-2",
      },
      record: record({
        decisions: {
          advertising: "granted",
          "advertising-measurement": "granted",
          analytics: "denied",
        },
        method: "granular",
      }),
      schemaVersion: 1,
    };
    const held = writableStore({
      pendingGrant: unconfirmed.pendingGrant,
      record: unconfirmed.record,
    });
    const browser = await inTheBrowser(held.store, NOW, {
      privacyRestrictions: ADVERTISING,
    });
    const options = { now: NOW, privacyRestrictions: ADVERTISING };

    // The cookie still holds the unconfirmed choice. It permits what the
    // record and the choice both grant, with dependencies kept, less the set.
    expect(
      reader().read(cookie(unconfirmed), options).permittedPurposeIds,
    ).toEqual([]);
    expect(
      reader().read(cookie(unconfirmed), { now: NOW }).permittedPurposeIds,
    ).toEqual(["advertising"]);

    // The browser then confirms it: the cookie holds the confirmed record.
    const settled = held.state() as { readonly pendingGrant?: unknown };
    expect(settled.pendingGrant).toBeUndefined();
    expect(
      (settled as { readonly record: { readonly decisions: unknown } }).record
        .decisions,
    ).toEqual(unconfirmed.pendingGrant.candidate.decisions);
    const server = reader().read(
      cookie({ ...settled, schemaVersion: 1 }),
      options,
    ).permittedPurposeIds;
    expect(server).toEqual(browser);
    expect(server).toEqual(["analytics"]);
  });
});

describe("a privacyRestrictions set never grants", () => {
  it("permits nothing for a refusal, with or without a set", () => {
    const options = { now: NOW, privacyRestrictions: ADVERTISING };

    expect(
      reader().read(cookie(REFUSAL), asReadOptions(options))
        .permittedPurposeIds,
    ).toEqual([]);
    expect(
      reader().read(cookie(REFUSAL), { now: NOW }).permittedPurposeIds,
    ).toEqual([]);
  });

  it("reads an empty set as no set", () => {
    const without = reader().read(cookie(ACCEPT_ALL), { now: NOW });
    const empty = reader().read(
      cookie(ACCEPT_ALL),
      asReadOptions({
        now: NOW,
        privacyRestrictions: EMPTY,
      }),
    );

    expect(empty.permittedPurposeIds).toEqual(without.permittedPurposeIds);
    expect(empty.permittedPurposeIds).toEqual([
      "advertising",
      "advertising-measurement",
      "analytics",
    ]);
  });
});

describe("a malformed privacyRestrictions set", () => {
  const getter = Object.defineProperty({ now: NOW }, "privacyRestrictions", {
    enumerable: true,
    get: () => ADVERTISING,
  });

  it.each([
    ["null", { now: NOW, privacyRestrictions: null }],
    ["a string", { now: NOW, privacyRestrictions: "advertising" }],
    [
      "another source",
      { now: NOW, privacyRestrictions: { ...ADVERTISING, source: "other" } },
    ],
    [
      "purposeIds that is not an array",
      { now: NOW, privacyRestrictions: { ...ADVERTISING, purposeIds: "a" } },
    ],
    [
      "purposeIds holding a non-string",
      { now: NOW, privacyRestrictions: { ...ADVERTISING, purposeIds: [1] } },
    ],
    ["a set held through a getter", getter],
  ])(
    "throws a TypeError naming privacyRestrictions for %s",
    (_case, options) => {
      const error = thrownBy(() =>
        reader().read(cookie(ACCEPT_ALL), asReadOptions(options)),
      );

      expect(error).toBeInstanceOf(TypeError);
      expect((error as TypeError).message).toContain("privacyRestrictions");
    },
  );
});

describe("a reader created with globalPrivacyControl", () => {
  const withGpc = reader({
    globalPrivacyControl: { purposeIds: ["analytics"] },
  });

  it("refuses a read that passes privacyRestrictions", () => {
    const error = thrownBy(() =>
      withGpc.read(
        cookie(ACCEPT_ALL),
        asReadOptions({
          now: NOW,
          privacyRestrictions: ADVERTISING,
        }),
      ),
    );

    expect(error).toEqual(
      new TypeError(
        "globalPrivacyControl and privacyRestrictions cannot be used together.",
      ),
    );
  });

  it("reads without it as before", () => {
    expect(
      withGpc.read(cookie(ACCEPT_ALL), { now: NOW, secGpc: "1" })
        .permittedPurposeIds,
    ).toEqual(["advertising", "advertising-measurement"]);
  });
});

describe("a region profile without globalPrivacyControl", () => {
  const lists = { optOutPurposeIds: ["analytics"], optOutRegions: ["US"] };
  const profiled = () => reader({ regionProfile: lists });

  it("is created, and refuses a read without privacyRestrictions", () => {
    const error = thrownBy(() =>
      profiled().read(undefined, { now: NOW, region: "US" }),
    );

    expect(error).toEqual(
      new TypeError(
        "regionProfile requires globalPrivacyControl for each of its purposes, or privacyRestrictions on each read.",
      ),
    );
  });

  it.each([
    ["restricts nothing", EMPTY, ["analytics"]],
    ["restricts the purpose", { ...EMPTY, purposeIds: ["analytics"] }, []],
  ] as const)(
    "permits what the browser permits when the set %s",
    async (_case, privacyRestrictions, expected) => {
      const emptyStore: DecisionStore = {
        clear: () => Promise.resolve(),
        clearIfCurrent: () => Promise.resolve("cleared" as const),
        compareAndSet: () => Promise.resolve({ status: "written" as const }),
        read: () => Promise.resolve({ status: "missing" as const }),
      };
      const browser = await inTheBrowser(emptyStore, NOW, {
        privacyRestrictions,
        regionProfile: { ...lists, region: "US" },
      });
      const server = profiled().read(
        undefined,
        asReadOptions({
          now: NOW,
          privacyRestrictions,
          region: "US",
        }),
      ).permittedPurposeIds;

      expect(server).toEqual(browser);
      expect(server).toEqual(expected);
    },
  );
});

describe("the profile rule holds for every read", () => {
  const lists = { optOutPurposeIds: ["analytics"], optOutRegions: ["US"] };
  const profiled = () => reader({ regionProfile: lists });

  it("throws for a read with an accept-all cookie and no set", () => {
    const error = thrownBy(() =>
      profiled().read(cookie(ACCEPT_ALL), { now: NOW, region: "US" }),
    );

    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toContain("privacyRestrictions");
    expect((error as TypeError).message).toContain("regionProfile");
  });

  it.each([
    ["no cookie, from a listed region", undefined],
    ["an accept-all cookie", cookie(ACCEPT_ALL)],
  ])("throws for an explicit undefined set with %s", (_case, header) => {
    const error = thrownBy(() =>
      profiled().read(
        header,
        asReadOptions({
          now: NOW,
          privacyRestrictions: undefined,
          region: "US",
        }),
      ),
    );

    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toContain("regionProfile");
  });

  it("ignores secGpc without globalPrivacyControl, so the set alone decides", () => {
    const read = (purposeIds: string[]) =>
      profiled().read(
        undefined,
        asReadOptions({
          now: NOW,
          privacyRestrictions: { ...EMPTY, purposeIds },
          region: "US",
          secGpc: "1",
        }),
      ).permittedPurposeIds;

    expect(read([])).toEqual(["analytics"]);
    expect(read(["analytics"])).toEqual([]);
  });
});

describe("the shape of a set on a globalPrivacyControl reader", () => {
  const withGpc = reader({
    globalPrivacyControl: { purposeIds: ["analytics"] },
  });

  it("reads an explicit undefined as no set", () => {
    expect(
      withGpc.read(
        cookie(ACCEPT_ALL),
        asReadOptions({
          now: NOW,
          privacyRestrictions: undefined,
          secGpc: "1",
        }),
      ).permittedPurposeIds,
    ).toEqual(["advertising", "advertising-measurement"]);
  });

  it("throws a TypeError naming privacyRestrictions for an inherited set", () => {
    const options = Object.assign(
      Object.create({ privacyRestrictions: ADVERTISING }) as object,
      { now: NOW },
    );
    const error = thrownBy(() =>
      withGpc.read(cookie(ACCEPT_ALL), asReadOptions(options)),
    );

    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toContain("privacyRestrictions");
    expect((error as TypeError).message).not.toContain("cannot be used");
  });

  it.each([
    ["a malformed resourceIds", { ...ADVERTISING, resourceIds: "r" }],
    ["a malformed serviceIds", { ...ADVERTISING, serviceIds: [1] }],
  ])("throws a TypeError naming privacyRestrictions for %s", (_case, set) => {
    // A plain reader, so the shape check is what throws.
    const error = thrownBy(() =>
      reader().read(
        cookie(ACCEPT_ALL),
        asReadOptions({ now: NOW, privacyRestrictions: set }),
      ),
    );

    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toContain("privacyRestrictions");
    expect((error as TypeError).message).not.toContain("cannot be used");
  });
});
