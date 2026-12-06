import { describe, expect, it } from "vitest";

import {
  createAutoOpenCookieFactory,
  establishAutoGoogleConsentDefaults,
  type AutoOpenCookieGoogleInput,
  type AutoOpenCookieStorage,
} from "../auto.js";
import { createSequentialIdGenerator } from "./auto-product-test-fixtures.test-helper.js";

// The auto product's Google input carries adsDataRedaction. True sends
// gtag("set", "ads_data_redaction", true) with the denied default. False and
// a missing key send no set. A value that is not a boolean is refused after
// the denied default, with no set, and a set call that throws means the
// defaults were not established.

const DENIED = {
  ad_personalization: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  analytics_storage: "denied",
};
const DEFAULT = ["consent", "default", DENIED];
const SET = ["set", "ads_data_redaction", true];
const UPDATE = [
  "consent",
  "update",
  {
    ad_personalization: "denied",
    ad_storage: "granted",
    ad_user_data: "denied",
    analytics_storage: "denied",
  },
];
const BOOLEAN_ERROR = new TypeError(
  "Consent Mode adsDataRedaction must be a boolean.",
);
const COMMAND_FAILED =
  "Google Consent Mode defaults failed with status command-failed.";

function memoryStorage(): AutoOpenCookieStorage {
  const state = new Map<string, string>();
  return {
    getItem: (key) => state.get(key) ?? null,
    removeItem: (key) => {
      state.delete(key);
    },
    setItem: (key, value) => {
      state.set(key, value);
    },
  };
}

/** Records every call, then fails the set when asked. */
function recorder(failsOnSet = false) {
  const calls: unknown[][] = [];
  const command: AutoOpenCookieGoogleInput["command"] = (...call) => {
    calls.push([...call]);
    const name: unknown = call[0];
    if (failsOnSet && name === "set") {
      throw new Error("The tag refused the call.");
    }
  };
  // Some inputs carry values the type does not allow, so each one is built
  // through unknown, as in capture-auto-inputs.test.ts.
  const input = (
    adsDataRedaction: unknown,
    includeAdsDataRedaction: boolean,
  ): AutoOpenCookieGoogleInput =>
    (includeAdsDataRedaction
      ? {
          adsDataRedaction,
          command,
          mapping: { adStorageResourceIds: ["ads"] },
          mode: "advanced",
        }
      : {
          command,
          mapping: { adStorageResourceIds: ["ads"] },
          mode: "advanced",
        }) as unknown as AutoOpenCookieGoogleInput;
  return { calls, command, input };
}

function createClient(google: AutoOpenCookieGoogleInput) {
  return createAutoOpenCookieFactory({ consentDurationMs: 60_000 }).create({
    google,
    idGenerator: createSequentialIdGenerator(),
    now: () => 1_000,
    persistence: { kind: "unavailable" },
  });
}

describe("ads data redaction on the auto Google input", () => {
  it("sends the set with the defaults, and a client from that result sends neither again", async () => {
    const { calls, input } = recorder();
    const google = establishAutoGoogleConsentDefaults(input(true, true));

    expect(calls).toEqual([DEFAULT, SET]);

    const client = createAutoOpenCookieFactory({
      consentDurationMs: 60_000,
    }).create({
      google,
      idGenerator: createSequentialIdGenerator(),
      now: () => 1_000,
      persistence: { kind: "local-storage", storage: memoryStorage() },
      resources: [{ id: "ads", serviceId: "ads-service" }],
    });
    expect(calls).toEqual([DEFAULT, SET]);
    await client.initialize();
    expect(calls).toEqual([DEFAULT, SET]);

    const decision = await client.acceptAll();
    expect(decision.outcome).toBe("committed");
    expect(calls).toEqual([DEFAULT, SET, UPDATE]);
  });

  it("sends the set when a client is created with adsDataRedaction true", () => {
    const { calls, input } = recorder();

    createClient(input(true, true));

    expect(calls).toEqual([DEFAULT, SET]);
  });

  it.each([
    ["adsDataRedaction: false", false, true],
    ["the key left out", undefined, false],
  ] as const)("sends no set for %s", (_label, value, include) => {
    const established = recorder();
    establishAutoGoogleConsentDefaults(established.input(value, include));
    expect(established.calls).toEqual([DEFAULT]);

    const created = recorder();
    createClient(created.input(value, include));
    expect(created.calls).toEqual([DEFAULT]);
  });

  it.each(["true", 1, null])(
    "refuses adsDataRedaction %j from establish and create after the denied default",
    (value) => {
      const { calls, input } = recorder();
      const google = input(value, true);

      expect(() => establishAutoGoogleConsentDefaults(google)).toThrow(
        BOOLEAN_ERROR,
      );
      expect(calls).toEqual([DEFAULT]);
      expect(() => createClient(google)).toThrow(BOOLEAN_ERROR);
      expect(calls).toEqual([DEFAULT, DEFAULT]);
    },
  );

  it("fails the defaults when the set call throws", () => {
    const established = recorder(true);
    expect(() =>
      establishAutoGoogleConsentDefaults(established.input(true, true)),
    ).toThrow(COMMAND_FAILED);

    const created = recorder(true);
    expect(() => createClient(created.input(true, true))).toThrow(
      COMMAND_FAILED,
    );
  });
});
