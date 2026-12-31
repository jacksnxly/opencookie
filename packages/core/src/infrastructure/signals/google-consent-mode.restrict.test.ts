import { describe, expect, it, vi } from "vitest";

import {
  createGoogleConsentModeBroadcaster,
  type GoogleConsentModeBroadcaster,
  type GoogleConsentModeCall,
  type GoogleConsentModeState,
} from "../../infrastructure.js";

const DENIED = {
  adPersonalization: "denied",
  adStorage: "denied",
  adUserData: "denied",
  analyticsStorage: "denied",
} as const satisfies GoogleConsentModeState;
const AD_STORAGE = { ...DENIED, adStorage: "granted" } as const;
const ANALYTICS = { ...DENIED, analyticsStorage: "granted" } as const;
const BOTH = { ...AD_STORAGE, analyticsStorage: "granted" } as const;

function sender() {
  const command = vi.fn<(...call: GoogleConsentModeCall) => void>();
  const broadcaster = createGoogleConsentModeBroadcaster({
    command,
  }) as Required<GoogleConsentModeBroadcaster>;
  return { broadcaster, command };
}

describe("an early Consent Mode restriction", () => {
  it("is no part of what a site's own broadcaster has to implement", () => {
    const { establishDeniedDefaults, mode, update } = sender().broadcaster;
    const own: GoogleConsentModeBroadcaster = {
      establishDeniedDefaults,
      mode,
      update,
    };
    expect(own.restrict).toBeUndefined();
  });

  it("only removes grants and keeps the signals still permitted", () => {
    const { broadcaster, command } = sender();
    broadcaster.restrict(BOTH);
    expect(command).not.toHaveBeenCalled();
    broadcaster.establishDeniedDefaults();
    broadcaster.restrict(BOTH);
    expect(command).toHaveBeenCalledTimes(1);
    broadcaster.update(BOTH);
    broadcaster.restrict({ ...BOTH, adUserData: "granted" });
    expect(command).toHaveBeenCalledTimes(2);

    expect(
      broadcaster.restrict({ ...AD_STORAGE, adUserData: "granted" }),
    ).toEqual({ status: "sent" });
    expect(command).toHaveBeenCalledTimes(3);
    expect(command).toHaveBeenLastCalledWith("consent", "update", {
      ad_personalization: "denied",
      ad_storage: "granted",
      ad_user_data: "denied",
      analytics_storage: "denied",
    });
  });

  it("skips the following equal update once and still repeats regular updates", () => {
    const { broadcaster, command } = sender();
    broadcaster.establishDeniedDefaults();
    broadcaster.update(ANALYTICS);
    broadcaster.restrict(DENIED);
    expect(command).toHaveBeenCalledTimes(3);

    expect(broadcaster.update(DENIED)).toEqual({ status: "sent" });
    expect(command).toHaveBeenCalledTimes(3);
    expect(broadcaster.update(DENIED)).toEqual({ status: "sent" });
    expect(command).toHaveBeenCalledTimes(4);
  });

  it("sends a different update and sends the denial again after an intervening grant", () => {
    const { broadcaster, command } = sender();
    broadcaster.establishDeniedDefaults();
    broadcaster.update(ANALYTICS);
    broadcaster.restrict(DENIED);
    expect(command).toHaveBeenCalledTimes(3);

    expect(broadcaster.update(AD_STORAGE)).toEqual({ status: "sent" });
    expect(command).toHaveBeenCalledTimes(4);
    expect(command.mock.lastCall?.[2].ad_storage).toBe("granted");
    expect(broadcaster.update(DENIED)).toEqual({ status: "sent" });
    expect(command).toHaveBeenCalledTimes(5);
    expect(command.mock.lastCall?.[2].ad_storage).toBe("denied");
  });

  it("tries the denial again when the early command threw", () => {
    const { broadcaster, command } = sender();
    broadcaster.establishDeniedDefaults();
    broadcaster.update(ANALYTICS);
    command.mockImplementationOnce(() => {
      throw new Error("The command failed.");
    });

    expect(broadcaster.restrict(DENIED)).toEqual({ status: "command-failed" });
    expect(broadcaster.update(DENIED)).toEqual({ status: "sent" });
    expect(command).toHaveBeenCalledTimes(4);
    expect(command.mock.calls[2]).toEqual(command.mock.calls[3]);
  });
});
