import type { DecisionStore } from "../application/persistence/persist-grant.js";
import { createOpenCookieKernel } from "../application/runtime/create-open-cookie-kernel.js";
import type { ConsentRuntimeProjectionContext } from "../application/runtime/consent-runtime-projection-context.js";
import { projectCurrentConsentPolicy } from "../application/runtime/project-consent-runtime-kernel.js";
import type { ConsentRuntimeTransitionEffect } from "../application/runtime/execute-consent-runtime-decision-kernel.js";
import type {
  ConsentRuntimeAftercareHook,
  OpenCookie,
  OpenCookieIdKind,
  OpenCookieKernelOptions,
  OpenCookiePortContext,
} from "../application/runtime/open-cookie-kernel-contract.js";
import { CONSENT_RECORD_SCHEMA_VERSION } from "../domain/consent-decisioning/consent-record.js";
import {
  defineAutoPolicy,
  defineAutoResourcePolicy,
} from "../domain/policy-catalogue/define-auto-policy.js";
import { resolveGpcRestrictions } from "../domain/privacy-preference-resolution/resolve-gpc-restrictions.js";
import { resolveGpcSignal } from "../domain/privacy-preference-resolution/resolve-gpc-signal.js";
import { captureDataProperty } from "../domain/shared/capture-data-property.js";
import type { ProcessingRestrictionSet } from "../domain/shared/processing-restriction.js";
import { resolveRegionOptOut } from "../domain/terminal-enforcement/region-profile.js";
import { resolveAllOfEffectiveAccess } from "../domain/terminal-enforcement/resolve-effective-access.js";
import {
  createAccessEnforcementReconciler,
  projectAccessEnforcementDecisions,
  type DiscoveredResourceState,
  type EnforcementOperationResult,
} from "../infrastructure/enforcement/reconcile-access.js";
import {
  projectGoogleConsentModeState,
  uncheckedGoogleConsentModeBroadcaster,
  type GoogleConsentModeBroadcaster,
  type GoogleConsentModeCommand,
} from "../infrastructure/signals/google-consent-mode.js";
import { createCapturedCookieDecisionStore } from "../infrastructure/storage/cookie-decision-store.js";
import { createLocalStorageDecisionStore } from "../infrastructure/storage/local-storage-decision-store.js";
import {
  captureAutoGoogleValues,
  captureAutoOpenCookieDefinitionValues,
  captureAutoOpenCookieRuntimeValues,
  type CapturedAutoController,
  type CapturedAutoGoogleMapping,
  type CapturedAutoGoogleValues,
  type CapturedAutoGpcValues,
  type CapturedAutoOpenCookieRuntimeOptions,
  type CapturedAutoPersistenceValues,
} from "./capture-auto-inputs.js";
import { createUnavailableDecisionStore } from "./unavailable-decision-store.js";

/** The complete policy definition of the auto product. @public */
export interface AutoOpenCookieDefinition {
  readonly catalogueRevision?: string;
  readonly consentDurationMs: number;
  readonly consentId?: string;
  readonly disclosure?: string;
  readonly locale?: string;
  readonly policyVersion?: string;
  readonly purposeId?: string;
  readonly purposeLabel?: string;
}

/** A declarative resource bound to the captured purpose. @public */
export interface AutoOpenCookieResourceInput {
  readonly id: string;
  readonly serviceId: string;
}

/** Raw Web Storage handle for the local-storage persistence kind. @public */
export interface AutoOpenCookieStorage {
  readonly getItem: (key: string) => string | null;
  readonly removeItem: (key: string) => void;
  readonly setItem: (key: string, value: string) => void;
}

/** Raw persistence configuration resolved inside the auto product. @public */
export type AutoOpenCookiePersistenceInput =
  | {
      readonly domain?: string;
      readonly hostname: string;
      readonly key?: string;
      readonly kind: "cookie";
      readonly read: () => string;
      readonly registrableDomain?: string;
      readonly secure: boolean;
      readonly write: (serializedCookie: string) => void;
    }
  | {
      readonly key?: string;
      readonly kind: "local-storage";
      readonly storage: AutoOpenCookieStorage;
    }
  | { readonly kind: "unavailable" };

/** One raw Global Privacy Control observation. @public */
export interface AutoOpenCookieGpcObservation {
  readonly observedAtMs: number;
  readonly source: "browser" | "server";
  readonly value: "absent" | "disabled" | "enabled";
}

/** Raw GPC observations resolved inside the auto product. @public */
export interface AutoOpenCookieGpcInput {
  readonly navigationId: string;
  readonly observations: readonly AutoOpenCookieGpcObservation[];
}

/** Google Consent Mode resource mapping for the four v2 signals. @public */
export interface AutoOpenCookieGoogleResourceMapping {
  readonly adPersonalizationResourceIds?: readonly string[];
  readonly adStorageResourceIds?: readonly string[];
  readonly adUserDataResourceIds?: readonly string[];
  readonly analyticsStorageResourceIds?: readonly string[];
}

/**
 * Raw Google Consent Mode configuration for the auto product. When
 * `establishAutoGoogleConsentDefaults` or `create` refuses its input, the
 * all-denied default still goes out through `command` first, because Google
 * treats a consent type that was never set as granted. Nothing goes out when
 * `command`, or `create`'s `google` option, is defined by a getter, which is
 * never run, or when `command` is one `establishAutoGoogleConsentDefaults`
 * returned, whose default has already gone out.
 *
 * @public
 */
export interface AutoOpenCookieGoogleInput {
  /**
   * Sends `gtag("set", "ads_data_redaction", true)` right after the denied
   * default. While `ad_storage` is denied, Google then redacts ad click
   * identifiers in Google Ads and Floodlight requests; it has no effect once
   * `ad_storage` is granted. `command` receives this call too, so pass `gtag`
   * or a function that forwards every call to it: one that keeps only Consent
   * Mode calls drops it, and nothing is redacted. Off by default.
   * `establishAutoGoogleConsentDefaults` sends the call with the defaults.
   */
  readonly adsDataRedaction?: boolean;
  readonly command: GoogleConsentModeCommand;
  readonly mapping?: AutoOpenCookieGoogleResourceMapping;
  readonly mode: "advanced" | "basic";
}

/** Raw enforcement controller for one declared resource. @public */
export interface AutoOpenCookieController {
  readonly block: () => Promise<EnforcementOperationResult>;
  readonly cleanup: () => Promise<EnforcementOperationResult>;
  readonly discover: () => Promise<DiscoveredResourceState>;
  readonly start: () => Promise<EnforcementOperationResult>;
  readonly stop: () => Promise<void>;
}

/** Raw runtime inputs of one auto client composition. @public */
export interface AutoOpenCookieRuntimeOptions {
  readonly broadcast?: (
    effect: ConsentRuntimeTransitionEffect,
    context?: OpenCookiePortContext,
  ) => Promise<void>;
  readonly controllers?: Readonly<Record<string, AutoOpenCookieController>>;
  readonly google?: AutoOpenCookieGoogleInput;
  readonly gpc?: AutoOpenCookieGpcInput;
  readonly idGenerator: (kind: OpenCookieIdKind) => string;
  readonly initialTime?: number;
  readonly now: () => number;
  readonly onEnforcementReady?: (
    enforceCurrentAccess: () => Promise<void>,
  ) => void;
  readonly onListenerError?: (error: unknown) => void;
  readonly persistence: AutoOpenCookiePersistenceInput;
  readonly reconcile?: (
    effect: ConsentRuntimeTransitionEffect,
    context?: OpenCookiePortContext,
  ) => Promise<void>;
  /**
   * Opt-out regions for the captured purpose, validated as createOpenCookie
   * validates its regionProfile. Its shape is that option's
   * RegionProfileOptions, written out so the auto entry adds no type. Pass
   * `gpc` with it: without `gpc`, Global Privacy Control restricts none of its
   * purposes. The drop-in refuses `data-oc-opt-out-regions` without
   * `data-oc-gpc-purpose-id` before it calls `create`.
   */
  readonly regionProfile?: {
    readonly optOutPurposeIds: readonly string[];
    readonly optOutRegions: readonly string[];
    readonly region?: string;
  };
  readonly resources?: readonly AutoOpenCookieResourceInput[];
}

/** The captured auto factory. @public */
export interface AutoOpenCookieFactory {
  readonly consentDurationMs: number;
  readonly create: (options: AutoOpenCookieRuntimeOptions) => OpenCookie;
  readonly expandCategorySelection: (
    categoryIds: readonly string[],
  ) => readonly string[];
  readonly policySections: readonly AutoOpenCookiePolicySection[];
  readonly purposeId: string;
}

/** One category-backed presentation section for the compact auto policy. @public */
export interface AutoOpenCookiePolicySection {
  readonly categoryId: string;
  readonly purposeIds: readonly string[];
}

const noopAftercare: ConsentRuntimeAftercareHook = Object.freeze(() =>
  Promise.resolve(),
);
const captureNoopAftercare = Object.freeze(
  (): ConsentRuntimeAftercareHook => noopAftercare,
);
// Keep listed-region decision cookies for 400 days so expired objections remain readable.
const LISTED_OPT_OUT_COOKIE_MINIMUM_AGE_SECONDS = 34_560_000;

function autoDecisionStore(
  persistence: CapturedAutoPersistenceValues,
  consentDurationMs: number,
  isListedOptOutRegion: boolean,
): DecisionStore {
  if (persistence[0] === "unavailable") {
    return createUnavailableDecisionStore();
  }
  if (persistence[0] === "local-storage") {
    return createLocalStorageDecisionStore({
      key: persistence[1],
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: persistence[2],
    });
  }
  const [, domain, hostname, key, read, registrableDomain, secure, write] =
    persistence;
  return createCapturedCookieDecisionStore({
    ...(domain === undefined || registrableDomain === undefined
      ? {}
      : {
          domain,
          registrableDomain,
        }),
    hostname,
    jar: Object.freeze({ read, write }),
    key,
    maxAgeSeconds: isListedOptOutRegion
      ? Math.max(
          Math.ceil(consentDurationMs / 1_000),
          LISTED_OPT_OUT_COOKIE_MINIMUM_AGE_SECONDS,
        )
      : Math.ceil(consentDurationMs / 1_000),
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    secure,
  });
}

function autoPrivacyRestrictions(
  gpc: CapturedAutoGpcValues | undefined,
  purposeId: string,
): ProcessingRestrictionSet | undefined {
  if (gpc === undefined) return undefined;
  const [navigationId, observations] = gpc;
  return resolveGpcRestrictions({
    resolution: resolveGpcSignal({
      navigationId,
      observations,
    }),
    whenEnabled: { purposeIds: [purposeId] },
  });
}

function requireGoogleUpdate(
  broadcaster: GoogleConsentModeBroadcaster,
  effect: ConsentRuntimeTransitionEffect,
  mapping: CapturedAutoGoogleMapping,
): void {
  const result = broadcaster.update(
    projectGoogleConsentModeState(effect.runtime.effectiveAccess, mapping),
  );
  if (result.status !== "sent") {
    throw new Error(
      `Google Consent Mode update failed with status ${result.status}.`,
    );
  }
}

function autoBroadcast(
  broadcast: CapturedAutoOpenCookieRuntimeOptions["broadcast"],
  google: CapturedAutoGoogleValues | undefined,
  broadcaster: GoogleConsentModeBroadcaster | undefined,
): OpenCookieKernelOptions["broadcast"] {
  if (broadcaster === undefined || google === undefined) {
    return broadcast;
  }
  return async (
    effect: ConsentRuntimeTransitionEffect,
    context?: OpenCookiePortContext,
  ): Promise<void> => {
    requireGoogleUpdate(broadcaster, effect, google[1]);
    await broadcast?.(effect, context);
  };
}

type AutoAccessEnforcement = (
  plan: ConsentRuntimeTransitionEffect["runtime"]["effectiveAccess"],
) => Promise<void>;

function autoAccessEnforcement(
  controllers: Readonly<Record<string, CapturedAutoController>> | undefined,
): AutoAccessEnforcement | undefined {
  if (controllers === undefined) return undefined;
  const reconciler = createAccessEnforcementReconciler({
    resources: controllers,
  });
  return async (plan) => {
    const result = await reconciler.reconcile(
      projectAccessEnforcementDecisions(plan),
    );
    if (result.failures.length) {
      throw new Error(
        `OpenCookie could not enforce ${String(result.failures.length)} declarative resource operation(s).`,
      );
    }
  };
}

function autoReconcile(
  reconcile: CapturedAutoOpenCookieRuntimeOptions["reconcile"],
  enforcement: AutoAccessEnforcement | undefined,
): OpenCookieKernelOptions["reconcile"] {
  if (enforcement === undefined) return reconcile;
  // The caller hears each effect once enforcement has settled, even when it
  // failed, so a correction or a denial whose cleanup fails still narrows
  // what the caller announces. A failed enforcement still fails the reconcile.
  return async (
    effect: ConsentRuntimeTransitionEffect,
    context?: OpenCookiePortContext,
  ): Promise<void> => {
    try {
      await enforcement(effect.runtime.effectiveAccess);
    } finally {
      await reconcile?.(effect, context);
    }
  };
}

// The commands establishAutoGoogleConsentDefaults returned. Each has already
// sent its default and drops the one default a later create repeats.
const establishedGoogleCommands = new WeakSet();

// Google treats an unset consent type as granted, so a refused setup still
// sends the all-denied default when `command` is an own data property whose
// value is a function. A getter is never called, and the input is the call's
// receiver, as in capture. An established command gets nothing, so its drop
// stays for the create that follows. Nothing here throws: the capture gives
// undefined for anything it cannot read, and the broadcaster catches a
// failing command, so the refusal's own error still leaves.
function sendDeniedDefaultForRefusedGoogle(input: unknown): void {
  const command = captureDataProperty(input, "command")?.value;
  if (
    typeof command === "function" &&
    !establishedGoogleCommands.has(command)
  ) {
    uncheckedGoogleConsentModeBroadcaster(
      {
        command: (...call) => {
          Reflect.apply(command, input, call);
        },
      },
      "basic",
    ).establishDeniedDefaults();
  }
}

// The public broadcaster refuses its own options, but only after it sends the
// all-denied default through any command, one
// establishAutoGoogleConsentDefaults returned included. So this entry makes the
// broadcaster without those checks: the capture refuses an unknown mode, this
// a non-boolean adsDataRedaction, and there is no wait time. A refusal here
// takes the path of any other: sendDeniedDefaultForRefusedGoogle, which sends
// nothing through an established command.
function refuseNonBooleanAdsDataRedaction(value: unknown): void {
  if (value !== undefined && typeof value !== "boolean") {
    throw new TypeError("Consent Mode adsDataRedaction must be a boolean.");
  }
}

/**
 * Sends the denied Google Consent Mode defaults now, before a factory exists.
 *
 * The defaults must precede any measurement command, but building the factory
 * and its client in that same task is what makes a cold first load long. When
 * `adsDataRedaction` is true, that call goes out with the defaults. The
 * returned input is the captured one with a command that drops the one
 * default a later `create` repeats; updates pass through. It carries no
 * `adsDataRedaction`, because that call has already gone out and a client
 * created from the result must not send it again. It fails as `create`
 * would: a refused input first sends the all-denied default through its
 * `command`, when that is a function held as a plain property and not one
 * this function returned, whose default has already gone out, then throws a
 * TypeError; a failing command throws.
 *
 * @public
 */
export function establishAutoGoogleConsentDefaults(
  input: AutoOpenCookieGoogleInput,
): AutoOpenCookieGoogleInput {
  let defaultsAttempted = false;
  try {
    const [command, mapping, mode, adsDataRedaction] =
      captureAutoGoogleValues(input);
    refuseNonBooleanAdsDataRedaction(adsDataRedaction);
    const broadcaster = uncheckedGoogleConsentModeBroadcaster(
      {
        // A missing value leaves it off; anything but a boolean was refused
        // above.
        adsDataRedaction: adsDataRedaction as boolean,
        command,
      },
      mode,
    );
    // Once the defaults are attempted, a failure sends nothing more.
    defaultsAttempted = true;
    const defaults = broadcaster.establishDeniedDefaults();
    if (defaults.status !== "sent") {
      throw new Error(
        `Google Consent Mode defaults failed with status ${defaults.status}.`,
      );
    }
    let repeated = false;
    const forward: GoogleConsentModeCommand = (...call) => {
      if (!repeated && call[1] === "default") {
        repeated = true;
        return;
      }
      command(...call);
    };
    establishedGoogleCommands.add(forward);
    return Object.freeze({ command: forward, mapping, mode });
  } catch (error) {
    if (!defaultsAttempted) sendDeniedDefaultForRefusedGoogle(input);
    throw error;
  }
}

/**
 * Creates the dedicated compact auto product factory. The complete definition
 * is captured once through own data descriptors, with the consent duration
 * validated before any other observation; the factory exposes only that
 * captured purpose id and consent duration, so cookie lifetime, policy
 * retention, and record expiry all derive from the same validated value.
 * In a region the profile lists as opt-out, an objection's record lasts at
 * least 366 days and the decision cookie at least 400 days.
 * Each `create` call captures its raw persistence, GPC, Google, controller,
 * clock, identifier, and callback inputs, resolves them into core-owned
 * frozen state, and composes the shared receipt-neutral lifecycle kernel
 * with a frozen no-op aftercare hook. The private kernel stays reachable
 * only through this closure.
 *
 * @public
 */
export function createAutoOpenCookieFactory(
  definition: AutoOpenCookieDefinition,
): AutoOpenCookieFactory {
  const [
    catalogueRevision,
    consentDurationMs,
    consentId,
    disclosure,
    locale,
    policyVersion,
    purposeId,
    purposeLabel,
  ] = captureAutoOpenCookieDefinitionValues(definition);
  const policy = defineAutoPolicy({
    catalogueRevision,
    consentDurationMs,
    disclosure,
    policyVersion,
    purposeId,
    purposeLabel,
  });

  const create = (options: AutoOpenCookieRuntimeOptions): OpenCookie => {
    let defaultsAttempted = false;
    try {
      const [
        runtimeBroadcast,
        controllers,
        google,
        gpc,
        idGenerator,
        initialTime,
        now,
        onEnforcementReady,
        onListenerError,
        persistence,
        runtimeReconcile,
        resources,
        regionProfile,
      ] = captureAutoOpenCookieRuntimeValues(options);
      const optOut = resolveRegionOptOut(
        regionProfile,
        policy.snapshot.policy.purposes,
      );
      const resourcePolicy = defineAutoResourcePolicy(policy, resources);
      const store = autoDecisionStore(
        persistence,
        consentDurationMs,
        optOut !== undefined,
      );
      const privacyRestrictions = autoPrivacyRestrictions(
        gpc,
        policy.purposeId,
      );
      const projectionContext: ConsentRuntimeProjectionContext = Object.freeze({
        ...(optOut === undefined ? {} : { optOut }),
        policyHistory: Object.freeze([policy.snapshot]),
        policySnapshot: policy.snapshot,
        ...(privacyRestrictions === undefined ? {} : { privacyRestrictions }),
        projectPolicy: projectCurrentConsentPolicy,
        // Each resource serves the one purpose, so the any-of rule stays out.
        resolveAccess: resolveAllOfEffectiveAccess,
        resourcePolicy,
      });
      let broadcaster: GoogleConsentModeBroadcaster | undefined;
      if (google !== undefined) {
        refuseNonBooleanAdsDataRedaction(google[3]);
        broadcaster = uncheckedGoogleConsentModeBroadcaster(
          {
            // A missing value leaves it off; anything but a boolean was refused
            // above.
            adsDataRedaction: google[3] as boolean,
            command: google[0],
          },
          google[2],
        );
        // Once the defaults are attempted, a failure sends nothing more.
        defaultsAttempted = true;
        const defaults = broadcaster.establishDeniedDefaults();
        if (defaults.status !== "sent") {
          throw new Error(
            `Google Consent Mode defaults failed with status ${defaults.status}.`,
          );
        }
      }
      const broadcast = autoBroadcast(runtimeBroadcast, google, broadcaster);
      const enforcement = autoAccessEnforcement(controllers);
      const reconcile = autoReconcile(runtimeReconcile, enforcement);

      const client = createOpenCookieKernel(
        Object.freeze({
          ...(broadcast === undefined ? {} : { broadcast }),
          consentDurationMs,
          ...(consentId === undefined ? {} : { consentId }),
          idGenerator,
          ...(initialTime === undefined ? {} : { initialTime }),
          ...(locale === undefined ? {} : { locale }),
          now,
          ...(onListenerError === undefined ? {} : { onListenerError }),
          ...(reconcile === undefined ? {} : { reconcile }),
          store,
        }),
        captureNoopAftercare,
        projectionContext,
      );
      if (onEnforcementReady !== undefined) {
        const enforceCurrentAccess = (): Promise<void> => {
          const { pendingGrant, runtime } = client.getSnapshot();
          const plan = runtime.effectiveAccess;
          // A refusal that is still being saved already blocks here. When this
          // command fails, the update that follows the save reports it. A grant
          // being announced is not in the snapshot yet, but Google has it.
          if (google !== undefined && pendingGrant?.phase !== "broadcast") {
            broadcaster?.restrict?.(
              projectGoogleConsentModeState(plan, google[1]),
            );
          }
          return enforcement?.(plan) ?? Promise.resolve();
        };
        Object.freeze(enforceCurrentAccess);
        onEnforcementReady(enforceCurrentAccess);
      }
      return client;
    } catch (error) {
      if (!defaultsAttempted) {
        sendDeniedDefaultForRefusedGoogle(
          captureDataProperty(options, "google")?.value,
        );
      }
      throw error;
    }
  };

  return Object.freeze({
    consentDurationMs,
    create,
    expandCategorySelection: policy.expandCategorySelection,
    policySections: policy.policySections,
    purposeId: policy.purposeId,
  });
}
