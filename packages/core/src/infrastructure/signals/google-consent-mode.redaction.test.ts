import { describe, expect, it } from "vitest";

import {
  createGoogleConsentModeBroadcaster,
  type GoogleConsentModeBroadcasterOptions,
  type GoogleConsentModeCommand,
  type GoogleConsentModeRedactingBroadcasterOptions,
  type GoogleConsentModeState,
  type GoogleTagSetCall,
  type GoogleTagSetCommand,
} from "../../infrastructure.js";

// Google redacts ad click identifiers in Google Ads and Floodlight requests
// while ad_storage is denied, once the page sets ads_data_redaction. The
// broadcaster sends that setting right after the denied default, only when
// asked, and never lets a grant through when the setting failed.

const DENIED = {
  ad_personalization: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  analytics_storage: "denied",
} as const;
const DEFAULT = ["consent", "default", DENIED];
const SET = ["set", "ads_data_redaction", true];
const GRANTED: GoogleConsentModeState = {
  adPersonalization: "granted",
  adStorage: "granted",
  adUserData: "granted",
  analyticsStorage: "granted",
};

/** A command that records every call it is given, then fails as told. */
function recorder(fails: (call: readonly unknown[]) => boolean = () => false) {
  const calls: unknown[][] = [];
  const command = (...call: unknown[]): void => {
    calls.push(call);
    if (fails(call)) throw new Error("The tag refused the call.");
  };
  return { calls, command };
}

// The shapes Google's tag is typed with: one generic signature keyed by the
// command, as @types/gtag.js 0.0.20 declares it, and the older one overload
// per command. Both must be accepted as a command that can redact.
interface TagConsentParams {
  ad_personalization?: "denied" | "granted";
  ad_storage?: "denied" | "granted";
  ad_user_data?: "denied" | "granted";
  analytics_storage?: "denied" | "granted";
  wait_for_update?: number;
}
interface TagCommands {
  config: [targetId: string, config?: Record<string, unknown>];
  consent: [action: "default" | "update", params: TagConsentParams];
  event: [name: string, params?: Record<string, unknown>];
  set:
    | [field: string, value: boolean | string | Record<string, unknown>]
    | [config: Record<string, unknown>];
}
type GenericTag = <Command extends keyof TagCommands>(
  command: Command,
  ...args: TagCommands[Command]
) => void;
interface OverloadedTag {
  (command: "config", targetId: string, config?: Record<string, unknown>): void;
  (
    command: "consent",
    action: "default" | "update",
    params: TagConsentParams,
  ): void;
  (
    command: "set",
    field: string,
    value: boolean | string | Record<string, unknown>,
  ): void;
  (command: "event", name: string, params?: { readonly value?: number }): void;
}

/** Whether the broadcaster takes options of this shape. */
type Accepts<Options> = [Options] extends [
  Parameters<typeof createGoogleConsentModeBroadcaster>[0],
]
  ? true
  : false;

// Both option shapes stay interfaces, so a site's own options, and an adapter
// published against an earlier core, can still extend them.
interface SiteOptions extends GoogleConsentModeBroadcasterOptions {
  readonly label?: string;
}
interface SiteRedactingOptions extends GoogleConsentModeRedactingBroadcasterOptions {
  readonly label?: string;
}

const TYPE_CHECKS = {
  aConsentOnlyCommandStillWorks: true as Accepts<{
    readonly command: GoogleConsentModeCommand;
  }>,
  aConsentOnlyCommandCannotRedact: false as Accepts<{
    readonly adsDataRedaction: true;
    readonly command: GoogleConsentModeCommand;
  }>,
  aConsentOnlyCommandCannotMaybeRedact: false as Accepts<{
    readonly adsDataRedaction: boolean;
    readonly command: GoogleConsentModeCommand;
  }>,
  aGenericTagCanRedact: true as Accepts<{
    readonly adsDataRedaction: true;
    readonly command: GenericTag;
  }>,
  anOverloadedTagCanRedact: true as Accepts<{
    readonly adsDataRedaction: true;
    readonly command: OverloadedTag;
  }>,
  aLooseCommandCanRedact: true as Accepts<{
    readonly adsDataRedaction: true;
    readonly command: (...call: unknown[]) => void;
  }>,
  aSiteInterfaceStillWorks: true as Accepts<SiteOptions>,
  aSiteRedactingInterfaceWorks: true as Accepts<SiteRedactingOptions>,
  theSetCall: ["set", "ads_data_redaction", true] satisfies GoogleTagSetCall,
} as const;
const SET_COMMAND: GoogleTagSetCommand = () => undefined;

describe("ads_data_redaction on the Consent Mode broadcaster", () => {
  it("sends the setting right after the denied default", () => {
    const { calls, command } = recorder();
    const broadcaster = createGoogleConsentModeBroadcaster({
      adsDataRedaction: true,
      command,
    });

    expect(broadcaster.establishDeniedDefaults()).toEqual({ status: "sent" });
    expect(calls).toEqual([DEFAULT, SET]);
  });

  it("keeps the wait time on the default in Advanced mode", () => {
    const { calls, command } = recorder();
    createGoogleConsentModeBroadcaster({
      adsDataRedaction: true,
      command,
      mode: "advanced",
      waitForUpdateMs: 500,
    }).establishDeniedDefaults();

    expect(calls).toEqual([
      ["consent", "default", { ...DENIED, wait_for_update: 500 }],
      SET,
    ]);
  });

  it("sends the setting once, and updates carry only consent", () => {
    const { calls, command } = recorder();
    const broadcaster = createGoogleConsentModeBroadcaster({
      adsDataRedaction: true,
      command,
    });
    broadcaster.establishDeniedDefaults();

    expect(broadcaster.establishDeniedDefaults()).toEqual({
      status: "already-sent",
    });
    expect(broadcaster.update(GRANTED)).toEqual({ status: "sent" });
    expect(calls).toEqual([
      DEFAULT,
      SET,
      [
        "consent",
        "update",
        {
          ad_personalization: "granted",
          ad_storage: "granted",
          ad_user_data: "granted",
          analytics_storage: "granted",
        },
      ],
    ]);
  });

  it.each([
    ["without the option", {}],
    ["with the option off", { adsDataRedaction: false }],
  ] as const)("sends no setting %s", (_case, extra) => {
    const { calls, command } = recorder();
    createGoogleConsentModeBroadcaster({
      command,
      ...extra,
    }).establishDeniedDefaults();

    expect(calls).toEqual([DEFAULT]);
  });

  it("keeps grants back when the setting fails, and a retry sends both again", () => {
    let refuse = true;
    const { calls, command } = recorder((call) => call[0] === "set" && refuse);
    const broadcaster = createGoogleConsentModeBroadcaster({
      adsDataRedaction: true,
      command,
    });

    expect(broadcaster.establishDeniedDefaults()).toEqual({
      status: "command-failed",
    });
    expect(broadcaster.update(GRANTED)).toEqual({
      status: "defaults-not-established",
    });
    expect(calls).toEqual([DEFAULT, SET]);

    refuse = false;
    expect(broadcaster.establishDeniedDefaults()).toEqual({ status: "sent" });
    expect(broadcaster.update(GRANTED)).toEqual({ status: "sent" });
    expect(calls.slice(2, 4)).toEqual([DEFAULT, SET]);
    expect(calls).toHaveLength(5);
  });

  it("sends no setting when the default fails", () => {
    const { calls, command } = recorder((call) => call[0] === "consent");
    const broadcaster = createGoogleConsentModeBroadcaster({
      adsDataRedaction: true,
      command,
    });

    expect(broadcaster.establishDeniedDefaults()).toEqual({
      status: "command-failed",
    });
    expect(calls).toEqual([DEFAULT]);
  });

  it.each([["true"], [1], [null], [{}]])(
    "refuses adsDataRedaction %j before sending anything",
    (value) => {
      const { calls, command } = recorder();
      expect(() =>
        createGoogleConsentModeBroadcaster({
          adsDataRedaction: value,
          command,
        } as never),
      ).toThrow(
        new TypeError("Consent Mode adsDataRedaction must be a boolean."),
      );
      expect(calls).toEqual([]);
    },
  );

  it("types a command that can redact as one that also takes the set call", () => {
    expect(TYPE_CHECKS).toEqual({
      aConsentOnlyCommandStillWorks: true,
      aConsentOnlyCommandCannotRedact: false,
      aConsentOnlyCommandCannotMaybeRedact: false,
      aGenericTagCanRedact: true,
      anOverloadedTagCanRedact: true,
      aLooseCommandCanRedact: true,
      aSiteInterfaceStillWorks: true,
      aSiteRedactingInterfaceWorks: true,
      theSetCall: ["set", "ads_data_redaction", true],
    });
    expect(typeof SET_COMMAND).toBe("function");
  });
});
