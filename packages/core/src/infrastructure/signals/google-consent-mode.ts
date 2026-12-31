import type { EffectiveAccessPlan } from "../../domain/terminal-enforcement/index.js";
import {
  captureDataArray,
  captureDataProperty,
} from "../../domain/shared/capture-data-property.js";

/** @public */
export type GoogleConsentStatus = "denied" | "granted";

/** @public */
export interface GoogleConsentModeState {
  readonly adPersonalization: GoogleConsentStatus;
  readonly adStorage: GoogleConsentStatus;
  readonly adUserData: GoogleConsentStatus;
  readonly analyticsStorage: GoogleConsentStatus;
}

/** @public */
export interface GoogleConsentModeResourceMapping {
  readonly adPersonalizationResourceIds?: readonly string[];
  readonly adStorageResourceIds?: readonly string[];
  readonly adUserDataResourceIds?: readonly string[];
  readonly analyticsStorageResourceIds?: readonly string[];
}

/**
 * The purposes each Consent Mode signal stands for, such as advertising for
 * the three ad signals. A signal is granted while every one is permitted.
 *
 * @public
 */
export interface GoogleConsentModePurposeMapping {
  readonly adPersonalizationPurposeIds?: readonly string[];
  readonly adStoragePurposeIds?: readonly string[];
  readonly adUserDataPurposeIds?: readonly string[];
  readonly analyticsStoragePurposeIds?: readonly string[];
}

/** @public */
export interface GoogleConsentModePayload {
  readonly ad_personalization: GoogleConsentStatus;
  readonly ad_storage: GoogleConsentStatus;
  readonly ad_user_data: GoogleConsentStatus;
  readonly analytics_storage: GoogleConsentStatus;
  readonly wait_for_update?: number;
}

/** @public */
export type GoogleConsentModeCall = [
  command: "consent",
  action: "default" | "update",
  payload: GoogleConsentModePayload,
];

/** @public */
export type GoogleConsentModeCommand = (...call: GoogleConsentModeCall) => void;

/** The Google tag call that turns on ads data redaction. */
type AdsDataRedactionCommand = (
  command: "set",
  field: "ads_data_redaction",
  value: true,
) => void;

/** @public */
export type GoogleConsentModeImplementation = "advanced" | "basic";

/** @public */
export interface GoogleConsentModeBroadcasterOptions {
  /**
   * Sends `gtag("set", "ads_data_redaction", true)` right after the denied
   * default. While `ad_storage` is denied, Google then redacts ad click
   * identifiers in Google Ads and Floodlight requests; it has no effect once
   * `ad_storage` is granted. `command` receives this call too, so pass `gtag`
   * or a function that forwards every call to it: one that keeps only Consent
   * Mode calls drops it, and nothing is redacted. Off by default.
   */
  readonly adsDataRedaction?: boolean;
  readonly command: GoogleConsentModeCommand;
  readonly mode?: GoogleConsentModeImplementation;
  readonly waitForUpdateMs?: number;
}

/** @public */
export type GoogleConsentModeBroadcastResult =
  | { readonly status: "already-sent" }
  | { readonly status: "command-failed" }
  | { readonly status: "defaults-not-established" }
  | { readonly status: "sent" };

/** @public */
export interface GoogleConsentModeBroadcaster {
  readonly establishDeniedDefaults: () => GoogleConsentModeBroadcastResult;
  readonly mode: GoogleConsentModeImplementation;
  /** Sends only the signals that are no longer granted. @internal */
  readonly restrict?: (
    state: GoogleConsentModeState,
  ) => GoogleConsentModeBroadcastResult;
  readonly update: (
    state: GoogleConsentModeState,
  ) => GoogleConsentModeBroadcastResult;
}

function payloadFromState(
  state: GoogleConsentModeState,
): Record<Signal, GoogleConsentStatus> {
  return {
    ad_storage: state.adStorage,
    ad_user_data: state.adUserData,
    ad_personalization: state.adPersonalization,
    analytics_storage: state.analyticsStorage,
  };
}

/**
 * Projects effective resource access into the four Consent Mode v2 fields.
 * A signal is granted while every resource mapped to it is allowed on
 * explicit consent or by a region profile's opt-out default. Empty, unknown,
 * blocked, or declared-exception-only mappings remain denied.
 *
 * @public
 */
export function projectGoogleConsentModeState(
  plan: EffectiveAccessPlan,
  mapping: GoogleConsentModeResourceMapping,
): GoogleConsentModeState {
  const resources = new Map(
    plan.resources.map((resource) => [resource.resourceId, resource]),
  );
  const statusFor = (resourceIds: unknown): GoogleConsentStatus => {
    const captured = captureDataArray<string>(resourceIds, Infinity);
    return captured?.length &&
      captured.every((resourceId) => {
        const resource = resources.get(resourceId);
        return (
          resource?.access === "allowed" &&
          (resource.basis === "explicit-consent" ||
            resource.basis === "opt-out-region")
        );
      })
      ? "granted"
      : "denied";
  };

  return Object.freeze({
    adPersonalization: statusFor(mapping.adPersonalizationResourceIds),
    adStorage: statusFor(mapping.adStorageResourceIds),
    adUserData: statusFor(mapping.adUserDataResourceIds),
    analyticsStorage: statusFor(mapping.analyticsStorageResourceIds),
  });
}

/**
 * Projects the permitted purposes into the four Consent Mode v2 fields, for
 * tags that load inside a container serving several purposes. A signal is
 * granted while every purpose mapped to it is permitted; one mapped to none
 * stays denied.
 *
 * @public
 */
export function projectGoogleConsentModePurposeState(
  permittedPurposeIds: readonly string[],
  mapping: GoogleConsentModePurposeMapping,
): GoogleConsentModeState {
  const permitted = new Set(permittedPurposeIds);
  const statusFor = (purposeIds: unknown): GoogleConsentStatus => {
    const captured = captureDataArray<string>(purposeIds, Infinity);
    return captured?.length &&
      captured.every((purposeId) => permitted.has(purposeId))
      ? "granted"
      : "denied";
  };

  return Object.freeze({
    adPersonalization: statusFor(mapping.adPersonalizationPurposeIds),
    adStorage: statusFor(mapping.adStoragePurposeIds),
    adUserData: statusFor(mapping.adUserDataPurposeIds),
    analyticsStorage: statusFor(mapping.analyticsStoragePurposeIds),
  });
}

const DENIED: GoogleConsentModePayload = Object.freeze({
  ad_storage: "denied",
  ad_user_data: "denied",
  ad_personalization: "denied",
  analytics_storage: "denied",
});

type Signal = Exclude<keyof GoogleConsentModePayload, "wait_for_update">;

/**
 * Creates a broadcaster that sends Google Consent Mode calls through
 * `command`: the all-denied default, then updates. It refuses a `mode` other
 * than `basic` or `advanced`, an `adsDataRedaction` that is not a boolean and
 * a `waitForUpdateMs` that is not a positive integer or is set in basic mode,
 * the default. Before it throws, it sends the all-denied default through
 * `command`, when that is a function the options hold as their own plain
 * property, not inherited or defined by a getter.
 *
 * @public
 */
export function createGoogleConsentModeBroadcaster(
  options: GoogleConsentModeBroadcasterOptions,
): GoogleConsentModeBroadcaster {
  const { mode = "basic" }: { readonly mode?: unknown } = options;
  // The all-denied default goes out before the TypeError, with no wait time
  // and no ads data redaction setting. `command` is read once as a data
  // property so a getter never runs, then called with `options` as its
  // receiver. `Reflect.apply` refuses anything that is not a function, so
  // that and a command that throws end in the same catch, and the refusal's
  // own error leaves.
  const refuse = (message: string): never => {
    try {
      Reflect.apply(
        captureDataProperty(options, "command")
          ?.value as GoogleConsentModeCommand,
        options,
        ["consent", "default", DENIED],
      );
    } catch {
      // Not a function, or the command threw.
    }
    throw new TypeError(message);
  };
  if (mode !== "basic" && mode !== "advanced") {
    refuse("Consent Mode mode must be basic or advanced.");
  }
  if (
    options.waitForUpdateMs !== undefined &&
    (!Number.isSafeInteger(options.waitForUpdateMs) ||
      options.waitForUpdateMs < 1)
  ) {
    refuse("Consent Mode wait time must be a positive integer.");
  }
  if (options.waitForUpdateMs !== undefined && mode === "basic") {
    refuse("Consent Mode wait time is only meaningful in advanced mode.");
  }
  if (
    options.adsDataRedaction !== undefined &&
    typeof options.adsDataRedaction !== "boolean"
  ) {
    refuse("Consent Mode adsDataRedaction must be a boolean.");
  }
  return uncheckedGoogleConsentModeBroadcaster(
    options,
    mode as GoogleConsentModeImplementation,
  );
}

/**
 * The broadcaster without the checks, for a caller that has made them. The
 * drop-in's entry captures and refuses its own options.
 *
 * @internal
 */
export function uncheckedGoogleConsentModeBroadcaster(
  options: Omit<GoogleConsentModeBroadcasterOptions, "mode">,
  mode: GoogleConsentModeImplementation,
): GoogleConsentModeBroadcaster {
  // What was sent last: nothing until the denied default is established.
  let last: GoogleConsentModePayload | undefined;
  let restricted = false;
  // A restriction goes out while the choice is still being saved, so it only
  // denies: what was not granted before stays denied. The update that follows
  // the save is not sent when it equals that restriction. Every other update
  // is, a repeated one included.
  const send = (
    state: GoogleConsentModeState,
    early: boolean,
  ): GoogleConsentModeBroadcastResult => {
    if (!last) {
      return { status: "defaults-not-established" };
    }
    const payload = payloadFromState(state);
    let changed = false;
    for (const field of Object.keys(DENIED) as Signal[]) {
      if (early && last[field] === "denied") payload[field] = last[field];
      changed ||= payload[field] !== last[field];
    }
    if (!changed && (early || restricted)) {
      restricted &&= early;
      return { status: "sent" };
    }
    try {
      options.command("consent", "update", Object.freeze(payload));
    } catch {
      return { status: "command-failed" };
    }
    last = payload;
    restricted = early;
    return { status: "sent" };
  };

  return Object.freeze({
    establishDeniedDefaults(): GoogleConsentModeBroadcastResult {
      if (last) return { status: "already-sent" };

      const payload: GoogleConsentModePayload =
        options.waitForUpdateMs === undefined
          ? DENIED
          : Object.freeze({
              ...DENIED,
              wait_for_update: options.waitForUpdateMs,
            });
      // The defaults count as established only once every call returned: a
      // requested redaction that failed keeps every update refused.
      try {
        options.command("consent", "default", payload);
        if (options.adsDataRedaction === true) {
          // `command` is typed for Consent Mode calls, and the option asks for
          // one that forwards every call to Google's tag, this one included.
          (options.command as unknown as AdsDataRedactionCommand)(
            "set",
            "ads_data_redaction",
            true,
          );
        }
      } catch {
        return { status: "command-failed" };
      }
      last = DENIED;
      return { status: "sent" };
    },
    mode,
    restrict: (state: GoogleConsentModeState) => send(state, true),
    update: (state: GoogleConsentModeState) => send(state, false),
  });
}
