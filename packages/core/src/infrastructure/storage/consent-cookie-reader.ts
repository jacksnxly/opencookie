import { projectConservativePersistenceFailure } from "../../application/persistence/conservative-projection.js";
import {
  toConsentRecord,
  type PersistedDecisionRecord,
} from "../../application/runtime/persisted-consent-record.js";
import { projectConsentRuntimeState } from "../../application/runtime/project-consent-runtime.js";
import { CONSENT_RECORD_SCHEMA_VERSION } from "../../domain/consent-decisioning/index.js";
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
} from "../../domain/privacy-preference-resolution/index.js";
import {
  captureDataArray,
  captureDataProperty,
} from "../../domain/shared/capture-data-property.js";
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
   * Without it the header restricts nothing. The signal never grants.
   */
  readonly globalPrivacyControl?: {
    readonly purposeIds: readonly string[];
  };
  /** The installed policy the browser enforces, from the same file. */
  readonly installedPolicy: InstalledOpenCookiePolicy;
  /** The consent cookie's name: `opencookie-consent` unless the site chose another. */
  readonly key?: string;
}

/** @public */
export interface ConsentCookieReadOptions {
  /** The current time in epoch milliseconds, such as `Date.now()`. */
  readonly now: number;
  /**
   * The request's `Sec-GPC` header. Only exactly `1` is the signal. A request
   * that repeats the header, joined with commas, carries it when any copy is
   * exactly `1`.
   */
  readonly secGpc?: string | null | undefined;
}

/**
 * The stored decision as a server may act on it. Only an `active` decision
 * permits a purpose; every other status permits nothing. A new choice the
 * browser is still storing only removes purposes: it never adds one.
 *
 * @public
 */
export type ConsentCookieReadResult =
  | {
      readonly permittedPurposeIds: readonly string[];
      readonly prompt: true;
      /**
       * `first-visit`: no decision cookie. `pending`: only a grant the browser
       * has not read back yet.
       */
      readonly status: "first-visit" | "pending";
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
   * Reads the decision in one request's Cookie header. Only `now` makes it
   * throw a `TypeError`: when it is not a safe integer, or is below 10^12
   * (September 2001) and so not epoch milliseconds, such as a time in
   * seconds. A missing, duplicated, malformed or foreign cookie reads as a
   * result that permits nothing.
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
 * It never permits a purpose the stored decision does not grant. It reads a
 * decision the browser is still restoring as that decision, and a choice the
 * browser is still saving as the purposes both decisions grant, while the
 * browser can permit less, or nothing, until it confirms them. It judges
 * expiry on the server's clock: while a visitor's clock runs ahead, a decision
 * the browser has let expire still reads as active here. Whatever it cannot
 * trust permits nothing. The options are verified once, and a `TypeError`
 * names the first invalid one.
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
  const defined = defineResourcePolicy({
    policy: policySnapshot.policy,
    resources: [],
    services: [],
  });
  const resourcePolicy: DefinedResourcePolicy = defined.ok
    ? defined.resourcePolicy
    : invalidInstalledPolicy();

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

    const matches =
      typeof cookieHeader === "string" ? candidates(cookieHeader, key) : [];
    if (matches.length === 0) return permitsNothing("first-visit");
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
    if (
      record.policyVersion !== policySnapshot.policyVersion ||
      record.catalogueDigest !== policySnapshot.catalogueDigest ||
      record.decisionSurfaceDigest !== policySnapshot.decisionSurfaceDigest
    ) {
      return invalid("policy-identity-mismatch");
    }

    const privacy =
      restrictedByGpc !== undefined && carriesGpcSignal(secGpc)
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
    // Projects the record at that time, as the browser does. Given a new
    // choice the browser is still storing, it projects what the browser keeps
    // when saving that choice fails, since the tab can close before it is
    // confirmed: a purpose the record and the choice both grant, and of those
    // only one whose dependencies are kept too. `undefined`: the browser
    // cannot use it.
    const project = (choice?: PersistedDecisionRecord) => {
      try {
        const runtime = projectConsentRuntimeState({
          consentRecord: toConsentRecord(
            choice === undefined
              ? record
              : projectConservativePersistenceFailure(record, choice)
                  .effectiveRecord,
          ),
          now: at,
          policySnapshot,
          ...privacy,
          resourcePolicy,
        });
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
