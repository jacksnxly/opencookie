import { projectConservativePersistenceFailure } from "../../application/persistence/conservative-projection.js";
import {
  toConsentRecord,
  type PersistedDecisionRecord,
} from "../../application/runtime/persisted-consent-record.js";
import {
  capturePolicyHistory,
  createVerifiedPolicyProjector,
  hasDuplicateHistory,
} from "../../application/runtime/reconcile-policy.js";
import { captureProcessingRestrictionSet } from "../../application/runtime/snapshot-consent-runtime-projection-context.js";
import { projectConsentRuntimeStateWith } from "../../application/runtime/project-consent-runtime-kernel.js";
import {
  CONSENT_RECORD_SCHEMA_VERSION,
  snapshotStoredConsentRecord,
} from "../../domain/consent-decisioning/index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type DefinedResourcePolicy,
  type PolicyDefinition,
  type PolicySnapshot,
} from "../../domain/policy-catalogue/index.js";
import {
  resolveGpcRestrictions,
  resolveGpcSignal,
  type ProcessingRestrictionSet,
} from "../../domain/privacy-preference-resolution/index.js";
import {
  captureDataArray,
  captureDataProperty,
} from "../../domain/shared/capture-data-property.js";
import {
  resolveEffectiveAccess,
  resolveOptOutEffectiveAccess,
  resolveRegionOptOut,
} from "../../domain/terminal-enforcement/index.js";
import { candidates, COOKIE_NAME } from "./cookie-header.js";
import { decodeDecisionRecordEnvelope } from "./decision-record-codec.js";

/**
 * The policy file `opencookie policy install --out` writes: the same object
 * the browser runtime is given as its installed policy.
 *
 * @public
 */
export interface InstalledOpenCookiePolicy {
  readonly catalogueDigest: string;
  readonly catalogueRevision: string;
  readonly decisionSurfaceDigest: string;
  readonly policy: unknown;
  readonly policyVersion: string;
}

/** @public */
export interface ConsentCookieReaderOptions {
  /**
   * Purposes a request's `Sec-GPC: 1` header restricts, as the browser option
   * of the same name restricts them for `navigator.globalPrivacyControl`.
   * Without it the header restricts nothing. The signal never grants. It
   * cannot be combined with the `privacyRestrictions` a read takes.
   */
  readonly globalPrivacyControl?: {
    readonly purposeIds: readonly string[];
  };
  /** The installed policy the browser enforces, from the same file. */
  readonly installedPolicy: InstalledOpenCookiePolicy;
  /** The consent cookie's name: `opencookie-consent` unless the site chose another. */
  readonly key?: string;
  /**
   * The same current-inclusive list the browser's `policyHistory` takes: the
   * installed policy and each earlier policy whose decisions still count, as
   * the browser's snapshots or as installed-policy files. Absent, the reader
   * knows only the installed policy. A list the browser would refuse throws a
   * `TypeError` when the reader is created, and a decision from a version the
   * list does not include permits nothing.
   */
  readonly policyHistory?: readonly InstalledOpenCookiePolicy[];
  /**
   * Regions the site names as opt-out, and the purposes that run there until
   * the visitor objects, as the browser's `regionProfile` option names them.
   * It is checked against the installed policy's purposes as the browser
   * checks it, and a malformed profile throws a `TypeError` here. Give it
   * either `globalPrivacyControl` listing each of `optOutPurposeIds`, or
   * `privacyRestrictions` with every read, as the browser needs one or the
   * other. A `globalPrivacyControl` that leaves one out throws a `TypeError`
   * here, and without `globalPrivacyControl` a read that passes no
   * `privacyRestrictions` throws one. Without a decision cookie, a request
   * from a region it lists permits these purposes, less those
   * `globalPrivacyControl` restricts for `Sec-GPC: 1` or the read's
   * `privacyRestrictions` restricts, and every purpose that depends on one,
   * and does not prompt. Every
   * decision cookie reads as without a profile. Its shape is the browser
   * option's `RegionProfileOptions` without `region`: the visitor's region
   * comes with each read, and a region given here is ignored.
   */
  readonly regionProfile?: {
    readonly optOutPurposeIds: readonly string[];
    readonly optOutRegions: readonly string[];
  };
}

/** @public */
export interface ConsentCookieReadOptions {
  /** The current time in epoch milliseconds, such as `Date.now()`. */
  readonly now: number;
  /**
   * The visitor's region for this request, as the site's server decided it,
   * for example `US` or `US-CA`: an ISO 3166-1 alpha-2 code or an ISO 3166-2
   * subdivision, compared after ASCII upper-casing. A country the reader's
   * `regionProfile` lists covers its subdivisions; a listed subdivision does
   * not cover its country. Only an own data property is read. A region that
   * is missing, not a string, not a code or not listed reads as without a
   * profile. OpenCookie never looks a region up itself. A response that
   * depends on it must not be stored by a shared cache.
   */
  readonly region?: string | null | undefined;
  /**
   * The restrictions the site resolved for this visitor, the same set the
   * browser's `privacyRestrictions` option takes, so the server and the browser
   * restrict the same purposes: `source` `"gpc"` and three arrays of strings
   * (`purposeIds`, `resourceIds`, `serviceIds`). Every purpose that depends on
   * a restricted one is restricted too. It only restricts, never grants, and
   * an empty set restricts nothing. Only an own data property is read. An
   * absent or `undefined` value means none, except on a reader with a
   * `regionProfile` and no `globalPrivacyControl`, where a read without the
   * set throws a `TypeError`. A malformed value, or one held through an
   * accessor, throws a `TypeError`. It cannot be passed to a reader
   * created with `globalPrivacyControl`, which throws a `TypeError`; the
   * browser bootstrap refuses the same pair.
   */
  readonly privacyRestrictions?: ProcessingRestrictionSet | undefined;
  /**
   * The request's `Sec-GPC` header. Only exactly `1` is the signal. A request
   * that repeats the header, joined with commas, carries it when any copy is
   * exactly `1`. A reader created without `globalPrivacyControl` ignores it,
   * including one with a `regionProfile`: the site resolves the signal into
   * `privacyRestrictions` itself.
   */
  readonly secGpc?: string | null | undefined;
}

/**
 * The stored decision as a server may act on it. An `active` decision permits
 * the purposes it grants. That includes the purposes a decision made under an
 * earlier policy version still grants when `policyHistory` carries that
 * version across. A purpose the change affected, and a purpose the new policy
 * adds, stay blocked. `prompt` is `true` while the change leaves a purpose to
 * ask about, one it added or one it affected that the decision granted, as
 * the browser asks again. A change that only removed purposes, or that touched
 * only purposes the decision denied, leaves the decision as it was, with
 * `prompt` `false`. A first visit from a region the
 * reader's `regionProfile` lists permits that profile's purposes; every other
 * status permits nothing. A new choice the browser is still storing only
 * removes purposes: it never adds one.
 *
 * @public
 */
export type ConsentCookieReadResult =
  | {
      readonly permittedPurposeIds: readonly string[];
      /**
       * `false` only from a region the reader's `regionProfile` lists, where
       * the browser does not prompt either.
       */
      readonly prompt: boolean;
      /** No decision cookie. */
      readonly status: "first-visit";
    }
  | {
      readonly permittedPurposeIds: readonly string[];
      readonly prompt: true;
      /** Only a grant the browser has not read back yet. */
      readonly status: "pending";
    }
  | {
      readonly permittedPurposeIds: readonly string[];
      readonly prompt: true;
      readonly reason:
        | "ambiguous-duplicate"
        | "future-schema"
        | "invalid-record"
        | "malformed-json"
        | "policy-identity-mismatch";
      readonly status: "invalid";
    }
  | {
      readonly decidedAt: number;
      readonly expiresAt: number;
      readonly method:
        "accept-all" | "granular" | "imported" | "reject-all" | "withdrawal";
      readonly permittedPurposeIds: readonly string[];
      readonly policyVersion: string;
      readonly prompt: boolean;
      readonly status: "active" | "expired" | "withdrawn";
    };

/** @public */
export interface ConsentCookieReader {
  /**
   * Reads the decision in one request's Cookie header. It throws a
   * `TypeError` for `now` when it is not a safe integer, or is below 10^12
   * (September 2001) and so not epoch milliseconds, such as a time in
   * seconds; for a malformed `privacyRestrictions`; for `privacyRestrictions`
   * given to a reader created with `globalPrivacyControl`; and, for a reader
   * with a `regionProfile` and no `globalPrivacyControl`, for a read without
   * `privacyRestrictions`. A duplicated, malformed or foreign cookie reads as a
   * result that permits nothing, and so does a missing one, unless the
   * reader's `regionProfile` lists the request's `region`. A decision made
   * under a policy version, catalogue or decision surface the reader's
   * `policyHistory` does not include is foreign (`policy-identity-mismatch`).
   */
  readonly read: (
    cookieHeader: string | null | undefined,
    options: ConsentCookieReadOptions,
  ) => ConsentCookieReadResult;
}

type InvalidReason = Extract<
  ConsentCookieReadResult,
  { readonly status: "invalid" }
>["reason"];

const DEFAULT_KEY = "opencookie-consent";
const REQUEST = "request";
const NOTHING: readonly string[] = Object.freeze([]);

function invalidInstalledPolicy(): never {
  throw new TypeError("The installed OpenCookie policy is invalid.");
}

function invalidKey(): never {
  throw new TypeError("Cookie key must be a valid HTTP cookie name.");
}

function noGpcPurpose(): never {
  throw new TypeError(
    "globalPrivacyControl.purposeIds must list at least one purpose.",
  );
}

/** An own data property, `undefined` when absent; anything else fails. */
function ownValue(source: unknown, field: string, fail: () => never): unknown {
  const captured = captureDataProperty(source, field);
  return captured === undefined ? fail() : captured?.value;
}

function invalidRestrictions(): never {
  throw new TypeError(
    'privacyRestrictions must be a restriction set: source "gpc" and arrays of purposeIds, resourceIds and serviceIds.',
  );
}

function requiredIdentifier(value: unknown, label: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} cannot be blank.`);
  }
}

/**
 * Verified as the browser verifies an installed policy: the digests must
 * derive again, so a policy edited after install is refused.
 */
function installedPolicySnapshot(installed: unknown): PolicySnapshot {
  const recorded = (field: keyof InstalledOpenCookiePolicy): unknown =>
    ownValue(installed, field, invalidInstalledPolicy);
  const catalogueRevision = recorded("catalogueRevision");
  const policyVersion = recorded("policyVersion");
  requiredIdentifier(catalogueRevision, "Catalogue revision");
  requiredIdentifier(policyVersion, "Policy version");
  const defined = definePolicy(recorded("policy") as PolicyDefinition);
  // A policy without purposes leaves a server nothing to read, so it is
  // refused as no policy, before its digests are compared.
  if (!defined.ok || defined.policy.purposes.length === 0) {
    invalidInstalledPolicy();
  }
  // The version and revision are used exactly as recorded.
  const snapshot = createPolicySnapshot({
    catalogueRevision: catalogueRevision as string,
    policy: defined.policy,
    policyVersion: policyVersion as string,
  });
  for (const digest of ["catalogueDigest", "decisionSurfaceDigest"] as const) {
    if (snapshot[digest] !== recorded(digest)) {
      throw new TypeError(
        `The installed OpenCookie policy does not derive its recorded ${digest}.`,
      );
    }
  }
  return snapshot;
}

/**
 * The browser's history, checked once: the shape it accepts, then each entry
 * verified as an installed policy, then the installed policy's identity, then
 * a repeated identity. Absent means the installed policy alone.
 */
function verifiedPolicyHistory(
  candidate: unknown,
  installed: PolicySnapshot,
): readonly PolicySnapshot[] | undefined {
  if (candidate === undefined) return undefined;
  const captured = capturePolicyHistory(candidate);
  if (!captured.valid) {
    throw new TypeError(
      "The OpenCookie policy history must be an array of installed policies.",
    );
  }
  const verified: PolicySnapshot[] = [];
  for (const snapshot of captured.snapshots) {
    try {
      verified.push(installedPolicySnapshot(snapshot));
    } catch {
      throw new TypeError(
        "The OpenCookie policy history holds an invalid installed policy.",
      );
    }
  }
  if (!verified.some((snapshot) => samePolicyIdentity(snapshot, installed))) {
    throw new TypeError(
      "The OpenCookie policy history must include the installed policy.",
    );
  }
  if (hasDuplicateHistory(verified)) {
    throw new TypeError("The OpenCookie policy history lists a policy twice.");
  }
  return Object.freeze(verified);
}

function samePolicyIdentity(
  left: {
    readonly catalogueDigest: string;
    readonly decisionSurfaceDigest: string;
    readonly policyVersion: string;
  },
  right: {
    readonly catalogueDigest: string;
    readonly decisionSurfaceDigest: string;
    readonly policyVersion: string;
  },
): boolean {
  return (
    left.policyVersion === right.policyVersion &&
    left.catalogueDigest === right.catalogueDigest &&
    left.decisionSurfaceDigest === right.decisionSurfaceDigest
  );
}

/** The cookie store's own name rule; absent means the drop-in's default. */
function cookieName(configured: unknown): string {
  const key = configured === undefined ? DEFAULT_KEY : configured;
  if (typeof key !== "string" || !COOKIE_NAME.test(key)) invalidKey();
  return key;
}

function gpcPurposeIds(
  configured: unknown,
  snapshot: PolicySnapshot,
): readonly string[] | undefined {
  if (configured === undefined) return undefined;
  const purposeIds = captureDataArray(
    ownValue(configured, "purposeIds", noGpcPurpose),
  );
  if (purposeIds === undefined || purposeIds.length === 0) noGpcPurpose();
  const known = new Set(snapshot.policy.purposes.map(({ id }) => id));
  const checked = purposeIds.map((purposeId) => {
    if (typeof purposeId !== "string" || purposeId.trim() === "") {
      throw new TypeError(
        "globalPrivacyControl.purposeIds must contain non-blank purpose ids.",
      );
    }
    return purposeId;
  });
  if (!checked.every((purposeId) => known.has(purposeId))) {
    throw new TypeError(
      "globalPrivacyControl.purposeIds must name purposes of the policy.",
    );
  }
  return Object.freeze(checked);
}

/** A region profile's two lists, captured as data and checked. */
interface RegionProfileLists {
  readonly optOutPurposeIds: readonly unknown[] | undefined;
  readonly optOutRegions: readonly unknown[] | undefined;
}

/**
 * Captures the profile's two lists once, as data, and checks them against
 * the policy's purposes with the browser's own rule, which throws its
 * `TypeError` for a malformed profile. A region given here is never read.
 */
function regionProfileLists(
  options: unknown,
  snapshot: PolicySnapshot,
): RegionProfileLists | undefined {
  const captured = captureDataProperty(options, "regionProfile");
  // An accessor or inherited profile is as malformed as a bad list.
  const profile = captured === undefined ? null : captured?.value;
  if (profile === undefined) return undefined;
  const list = (name: string) => {
    const entries = captureDataArray(captureDataProperty(profile, name)?.value);
    return entries && Object.freeze(entries);
  };
  const lists = Object.freeze({
    optOutPurposeIds: list("optOutPurposeIds"),
    optOutRegions: list("optOutRegions"),
  });
  resolveRegionOptOut(lists, snapshot.policy.purposes);
  return lists;
}

function permitsNothing(
  status: "first-visit" | "pending",
): ConsentCookieReadResult {
  return Object.freeze({ permittedPurposeIds: NOTHING, prompt: true, status });
}

function invalid(reason: InvalidReason): ConsentCookieReadResult {
  return Object.freeze({
    permittedPurposeIds: NOTHING,
    prompt: true,
    reason,
    status: "invalid",
  });
}

/**
 * W3C GPC §3.3: a request with several `Sec-GPC` headers carries the signal
 * when at least one is exactly `1`. Node.js and Fetch join repeated headers
 * with commas, so each comma-separated copy counts. Any other value, a
 * non-string included, carries no signal.
 */
function carriesGpcSignal(secGpc: unknown): boolean {
  return (
    typeof secGpc === "string" &&
    secGpc.split(",").some((copy) => copy.trim() === "1")
  );
}

/**
 * Creates a reader for the consent decision the browser stores in its cookie,
 * so a server can act on the same decision under the same installed policy.
 * It never permits a purpose a stored decision does not grant. Without a
 * decision cookie it permits nothing, except the purposes of a region profile
 * from a region that profile lists, as the browser does. It reads a
 * decision the browser is still restoring as that decision, and a choice the
 * browser is still saving as the purposes both decisions grant, while the
 * browser can permit less, or nothing, until it confirms them. It judges
 * expiry on the server's clock: while a visitor's clock runs ahead, a decision
 * the browser has let expire still reads as active here. Whatever it cannot
 * trust permits nothing. The options are verified once, and a `TypeError`
 * names the first invalid one. A read takes the visitor's
 * `privacyRestrictions`, the set the browser takes, and permits what the
 * browser permits under it.
 *
 * @public
 */
export function createConsentCookieReader(
  options: ConsentCookieReaderOptions,
): ConsentCookieReader {
  const policySnapshot = installedPolicySnapshot(
    ownValue(options, "installedPolicy", invalidInstalledPolicy),
  );
  const key = cookieName(ownValue(options, "key", invalidKey));
  const restrictedByGpc = gpcPurposeIds(
    ownValue(options, "globalPrivacyControl", noGpcPurpose),
    policySnapshot,
  );
  const regionProfile = regionProfileLists(options, policySnapshot);
  // The profile's purposes run until the visitor sends the signal, so the
  // reader must restrict each of them for it. Without `globalPrivacyControl`,
  // each read must pass `privacyRestrictions` instead.
  if (
    restrictedByGpc !== undefined &&
    regionProfile?.optOutPurposeIds?.some(
      (purposeId) => !restrictedByGpc.includes(purposeId as string),
    ) === true
  ) {
    throw new TypeError(
      "regionProfile requires globalPrivacyControl for each of its purposes.",
    );
  }
  const defined = defineResourcePolicy({
    policy: policySnapshot.policy,
    resources: [],
    services: [],
  });
  const resourcePolicy: DefinedResourcePolicy = defined.ok
    ? defined.resourcePolicy
    : invalidInstalledPolicy();
  const historySnapshots = verifiedPolicyHistory(
    ownValue(options, "policyHistory", () => {
      throw new TypeError(
        "The OpenCookie policy history must be an array of installed policies.",
      );
    }),
    policySnapshot,
  );
  const projector =
    createVerifiedPolicyProjector(policySnapshot, historySnapshots) ??
    invalidInstalledPolicy();

  function read(
    cookieHeader: string | null | undefined,
    readOptions: ConsentCookieReadOptions,
  ): ConsentCookieReadResult {
    let now: unknown;
    let secGpc: unknown;
    try {
      ({ now, secGpc } = readOptions);
    } catch {
      now = undefined;
    }
    const given = captureDataProperty(readOptions, "privacyRestrictions");
    if (typeof now !== "number" || !Number.isSafeInteger(now)) {
      throw new TypeError("now must be a finite safe integer.");
    }
    // A stored state is read no earlier than its latest transition, so a time
    // in seconds, zero or a negative number would read an expired decision as
    // active. Epoch milliseconds passed 10^12 in September 2001.
    if (now < 1_000_000_000_000) {
      throw new TypeError(
        "now must be epoch milliseconds, such as Date.now().",
      );
    }

    // A restriction never fails open: a set held through an accessor, or one
    // that is not the browser's shape, throws rather than reads as none.
    if (given === undefined) invalidRestrictions();
    const visitorRestrictions = given?.value;
    if (visitorRestrictions !== undefined && restrictedByGpc !== undefined) {
      throw new TypeError(
        "globalPrivacyControl and privacyRestrictions cannot be used together.",
      );
    }
    if (
      visitorRestrictions === undefined &&
      regionProfile !== undefined &&
      restrictedByGpc === undefined
    ) {
      throw new TypeError(
        "regionProfile requires globalPrivacyControl for each of its purposes, or privacyRestrictions on each read.",
      );
    }
    let captured: ProcessingRestrictionSet | undefined;
    if (visitorRestrictions !== undefined) {
      try {
        captured = captureProcessingRestrictionSet(visitorRestrictions);
      } catch {
        invalidRestrictions();
      }
    }

    const privacy =
      captured !== undefined
        ? { privacyRestrictions: captured }
        : restrictedByGpc !== undefined && carriesGpcSignal(secGpc)
          ? {
              privacyRestrictions: resolveGpcRestrictions({
                resolution: resolveGpcSignal({
                  navigationId: REQUEST,
                  observations: [
                    {
                      navigationId: REQUEST,
                      observedAtMs: now,
                      source: "server",
                      value: "enabled",
                    },
                  ],
                }),
                whenEnabled: { purposeIds: restrictedByGpc },
              }),
            }
          : {};

    const matches =
      typeof cookieHeader === "string" ? candidates(cookieHeader, key) : [];
    if (matches.length === 0) {
      // Without a decision cookie, a region the profile lists has the
      // browser's opt-out default after its empty read: the browser's own
      // projection, with the signal's restrictions and their dependants. The
      // region is read as data only, so reading it never throws.
      const optOut =
        regionProfile &&
        resolveRegionOptOut(
          {
            ...regionProfile,
            region: captureDataProperty(readOptions, "region")?.value,
          },
          policySnapshot.policy.purposes,
        );
      if (optOut === undefined) return permitsNothing("first-visit");
      const runtime = projectConsentRuntimeStateWith(
        { now, policySnapshot, ...privacy, resourcePolicy },
        projector.project,
        resolveOptOutEffectiveAccess,
        optOut,
      );
      return Object.freeze({
        permittedPurposeIds: runtime.permittedPurposeIds,
        prompt: runtime.consentEvaluation.prompt,
        status: "first-visit",
      });
    }
    if (matches.length > 1) return invalid("ambiguous-duplicate");
    let stored: ReturnType<typeof decodeDecisionRecordEnvelope>;
    try {
      stored = decodeDecisionRecordEnvelope(
        decodeURIComponent(matches[0] ?? ""),
        CONSENT_RECORD_SCHEMA_VERSION,
      );
    } catch {
      return invalid("malformed-json");
    }
    if (stored.status === "invalid") {
      return invalid(
        stored.reason === "future-schema" || stored.reason === "malformed-json"
          ? stored.reason
          : "invalid-record",
      );
    }
    if (stored.status !== "stored") return invalid("invalid-record");

    // A grant counts only after it is read back, so a pending grant never adds
    // a purpose. Alone, it permits nothing. A restore marker carries no new
    // choice, so the record is read as it is.
    const { pendingGrant, record } = stored.state;
    if (record === undefined) return permitsNothing("pending");
    const matchesInstalled = samePolicyIdentity(record, policySnapshot);
    if (
      !matchesInstalled &&
      !historySnapshots?.some((snapshot) =>
        samePolicyIdentity(snapshot, record),
      )
    ) {
      return invalid("policy-identity-mismatch");
    }

    // The browser never reads a stored state earlier than its latest
    // transition: the kernel lifts its clock to the state's `stateTime`, the
    // latest of the record's time and, for a choice it is still storing, that
    // choice's time and its receipt. A restore marker adds no time. The reader
    // takes the same time as the earliest possible now for the record and the
    // choice alike, so a visitor's clock ahead of this one neither dates a
    // decision in the future nor keeps one active that expired before the
    // receipt.
    const at = Math.max(
      now,
      record.withdrawnAt ?? record.decidedAt,
      pendingGrant?.kind === "decision"
        ? Math.max(
            pendingGrant.candidate.withdrawnAt ??
              pendingGrant.candidate.decidedAt,
            pendingGrant.receiptOccurredAt,
          )
        : 0,
    );
    // A record from an earlier entry is judged with that entry. Its evaluation
    // against the installed policy is invalid, so the status comes from the
    // reconciliation. The history was checked at creation, so a read passes
    // only the installed policy and, for an earlier record, that one entry.
    // A choice still being stored keeps the overlap when the stored decision
    // is still current, and keeps the stored decision's status when it is
    // expired or withdrawn.
    const projectRecord = (
      subject: PersistedDecisionRecord,
      policyHistory: readonly PolicySnapshot[],
    ) => {
      try {
        const capturedRecord = snapshotStoredConsentRecord(
          toConsentRecord(subject),
        );
        if (!capturedRecord.ok) return undefined;
        return projectConsentRuntimeStateWith(
          {
            consentRecord: capturedRecord.record,
            now: at,
            policyHistory,
            policySnapshot: projector.currentPolicy,
            ...privacy,
            resourcePolicy,
          },
          projector.project,
          resolveEffectiveAccess,
        );
      } catch {
        return undefined;
      }
    };
    if (!matchesInstalled && historySnapshots !== undefined) {
      const projectEarlier = (subject: PersistedDecisionRecord) => {
        const earlier = projector.policyHistory.find(
          (snapshot) =>
            samePolicyIdentity(snapshot, subject) &&
            !samePolicyIdentity(snapshot, projector.currentPolicy),
        );
        return projectRecord(
          subject,
          earlier === undefined
            ? [projector.currentPolicy]
            : [projector.currentPolicy, earlier],
        );
      };
      const storedDecision = (
        permittedPurposeIds: readonly string[],
        prompt: boolean,
        status: "active" | "expired" | "withdrawn",
      ): ConsentCookieReadResult =>
        Object.freeze({
          decidedAt: record.decidedAt,
          expiresAt: record.expiresAt,
          method: record.method,
          permittedPurposeIds,
          policyVersion: record.policyVersion,
          prompt,
          status,
        });
      if (pendingGrant?.kind === "decision") {
        // The stored grants are the earlier policy's. The browser intersects
        // the purposes that record still permits, then the choice.
        const carried = projectEarlier(record);
        const carriedReconciliation = carried?.policyReconciliation;
        const carriedStatus = carriedReconciliation?.status;
        if (
          carried === undefined ||
          carriedReconciliation === undefined ||
          carriedStatus === undefined ||
          carriedStatus === "invalid"
        ) {
          return invalid("invalid-record");
        }
        if (carriedStatus === "expired" || carriedStatus === "withdrawn") {
          return storedDecision(
            NOTHING,
            carriedReconciliation.prompt,
            carriedStatus,
          );
        }
        const reconciled = {
          ...record,
          decisions: Object.freeze(
            Object.fromEntries(
              carried.accessConsent.decisions.map(({ decision, purposeId }) => [
                purposeId,
                decision === "granted" ? "granted" : "denied",
              ]),
            ),
          ),
        } as PersistedDecisionRecord;
        const runtime = projectEarlier(
          projectConservativePersistenceFailure(
            reconciled,
            pendingGrant.candidate,
          ).effectiveRecord,
        );
        const status = runtime?.consentEvaluation.status;
        if (
          runtime === undefined ||
          (status !== "active" &&
            status !== "expired" &&
            status !== "withdrawn") ||
          runtime.policyReconciliation?.status === "invalid"
        ) {
          return invalid("invalid-record");
        }
        return storedDecision(
          runtime.permittedPurposeIds,
          runtime.policyReconciliation?.prompt ??
            runtime.consentEvaluation.prompt,
          status,
        );
      }
      const runtime = projectEarlier(record);
      const reconciliation = runtime?.policyReconciliation;
      if (runtime === undefined || reconciliation === undefined) {
        return invalid("invalid-record");
      }
      if (
        reconciliation.status === "requires-reconsent" ||
        reconciliation.status === "current"
      ) {
        return storedDecision(
          runtime.permittedPurposeIds,
          reconciliation.prompt,
          "active",
        );
      }
      if (reconciliation.status === "withdrawn") {
        return storedDecision(NOTHING, reconciliation.prompt, "withdrawn");
      }
      if (reconciliation.status === "expired") {
        return storedDecision(NOTHING, reconciliation.prompt, "expired");
      }
      return invalid("invalid-record");
    }
    // Projects the record at that time, as the browser does. Given a new
    // choice the browser is still storing, it projects what the browser keeps
    // when saving that choice fails, since the tab can close before it is
    // confirmed: a purpose the record and the choice both grant, and of those
    // only one whose dependencies are kept too. `undefined`: the browser
    // cannot use it.
    const project = (choice?: PersistedDecisionRecord) => {
      try {
        const runtime = projectRecord(
          choice === undefined
            ? record
            : projectConservativePersistenceFailure(record, choice)
                .effectiveRecord,
          [projector.currentPolicy],
        );
        if (runtime === undefined) return undefined;
        const { status } = runtime.consentEvaluation;
        return status === "invalid" ||
          status === "first-visit" ||
          runtime.policyReconciliation?.status === "invalid"
          ? undefined
          : {
              permittedPurposeIds: runtime.permittedPurposeIds,
              prompt:
                runtime.policyReconciliation?.prompt ??
                runtime.consentEvaluation.prompt,
              status,
            };
      } catch {
        return undefined;
      }
    };

    const confirmed = project();
    if (confirmed === undefined) return invalid("invalid-record");
    const kept =
      pendingGrant?.kind === "decision"
        ? project(pendingGrant.candidate)
        : confirmed;
    return Object.freeze({
      decidedAt: record.decidedAt,
      expiresAt: record.expiresAt,
      method: record.method,
      permittedPurposeIds: kept?.permittedPurposeIds ?? NOTHING,
      policyVersion: record.policyVersion,
      prompt: confirmed.prompt,
      status: confirmed.status,
    });
  }

  return Object.freeze({ read });
}
