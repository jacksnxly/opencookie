import { describe, expect, it } from "vitest";

import {
  createAutoOpenCookieFactory,
  establishAutoGoogleConsentDefaults,
  type AutoOpenCookieGoogleInput,
  type AutoOpenCookieRuntimeOptions,
} from "../auto.js";
import { createGoogleConsentModeBroadcaster } from "../infrastructure.js";
import {
  createMemoryStorage,
  createSequentialIdGenerator,
} from "./auto-product-test-fixtures.test-helper.js";

// Google counts a consent type that was never set as granted. So when core
// auto refuses a Google setup, it first sends the all-denied default through
// the setup's command, then throws the same error as before. Only the default
// goes out, never the ads data redaction set. A getter is never run to find
// the command, a command that throws there leaves the refusal's own error,
// and defaults that already went out are not sent again.

const DEFAULT = [
  "consent",
  "default",
  {
    ad_personalization: "denied",
    ad_storage: "denied",
    ad_user_data: "denied",
    analytics_storage: "denied",
  },
];
const SET = ["set", "ads_data_redaction", true];
const INVALID = new TypeError("Invalid auto consent runtime options.");
const BOOLEAN_ERROR = new TypeError(
  "Consent Mode adsDataRedaction must be a boolean.",
);
const COMMAND_FAILED =
  "Google Consent Mode defaults failed with status command-failed.";

function recorder(failsOnSet = false) {
  const calls: unknown[][] = [];
  const command = (...call: unknown[]): void => {
    calls.push(call);
    if (failsOnSet && call[0] === "set") {
      throw new Error("The tag refused the call.");
    }
  };
  return { calls, command };
}

// Refused inputs carry values the types do not allow, so each one is passed
// through unknown, as in capture-auto-inputs.test.ts.
function establish(input: unknown): AutoOpenCookieGoogleInput {
  return establishAutoGoogleConsentDefaults(input as AutoOpenCookieGoogleInput);
}

function create(google: unknown, extra: Record<string, unknown> = {}) {
  return createAutoOpenCookieFactory({ consentDurationMs: 60_000 }).create({
    google,
    idGenerator: createSequentialIdGenerator(),
    now: () => 1_000,
    persistence: { kind: "unavailable" },
    ...extra,
  } as unknown as AutoOpenCookieRuntimeOptions);
}

const REFUSED = [
  [
    "an invalid mode",
    (command: unknown) => ({ command, mode: "advance" }),
    INVALID,
  ],
  ["no mode", (command: unknown) => ({ command }), INVALID],
  [
    "a mapping that capture refuses",
    (command: unknown) => ({
      command,
      mapping: { adStorageResourceIds: ["ads​"] },
      mode: "advanced",
    }),
    INVALID,
  ],
  [
    "an unknown key",
    (command: unknown) => ({ command, mode: "advanced", waitForUpdateMs: 500 }),
    INVALID,
  ],
  [
    'adsDataRedaction "yes"',
    (command: unknown) => ({
      adsDataRedaction: "yes",
      command,
      mode: "advanced",
    }),
    BOOLEAN_ERROR,
  ],
  [
    "adsDataRedaction 1",
    (command: unknown) => ({ adsDataRedaction: 1, command, mode: "basic" }),
    BOOLEAN_ERROR,
  ],
] as const;

describe("a refused Google setup on core auto", () => {
  it.each(REFUSED)(
    "establish sends the denied default, then refuses %s",
    (_label, build, error) => {
      const { calls, command } = recorder();
      expect(() => establish(build(command))).toThrow(error);
      expect(calls).toEqual([DEFAULT]);
    },
  );

  it.each(REFUSED)(
    "create sends the denied default, then refuses %s",
    (_label, build, error) => {
      const { calls, command } = recorder();
      expect(() => create(build(command))).toThrow(error);
      expect(calls).toEqual([DEFAULT]);
    },
  );

  it("create sends the denied default when another option is refused", () => {
    const { calls, command } = recorder();
    expect(() =>
      create({ command, mode: "advanced" }, { surprise: true }),
    ).toThrow(INVALID);
    expect(calls).toEqual([DEFAULT]);
  });

  it("sends no ads data redaction set with the default on a refusal", () => {
    const established = recorder();
    expect(() =>
      establish({
        adsDataRedaction: true,
        command: established.command,
        mode: "advance",
      }),
    ).toThrow(INVALID);
    expect(established.calls).toEqual([DEFAULT]);

    const created = recorder();
    expect(() =>
      create({
        adsDataRedaction: true,
        command: created.command,
        mode: "advance",
      }),
    ).toThrow(INVALID);
    expect(created.calls).toEqual([DEFAULT]);
  });

  it("never runs a getter to find the command, and then sends nothing", () => {
    const { calls, command } = recorder();
    let reads = 0;
    const google = {
      mode: "advance",
      get command() {
        reads += 1;
        return command;
      },
    };
    expect(() => establish(google)).toThrow(INVALID);
    expect(() => create(google)).toThrow(INVALID);
    expect(reads).toBe(0);
    expect(calls).toEqual([]);
  });

  it("throws the refusal's own error when the command throws on the default", () => {
    const command = (): void => {
      throw new Error("gtag is broken");
    };
    expect(() => establish({ command, mode: "advance" })).toThrow(INVALID);
    expect(() => create({ command, mode: "advance" })).toThrow(INVALID);
  });

  it("refuses a command that is not a function with the same error", () => {
    expect(() => establish({ command: "gtag", mode: "advanced" })).toThrow(
      INVALID,
    );
    expect(() => create({ command: "gtag", mode: "advanced" })).toThrow(
      INVALID,
    );
  });

  it("sends no second default when the defaults themselves fail", () => {
    const established = recorder(true);
    expect(() =>
      establish({
        adsDataRedaction: true,
        command: established.command,
        mode: "advanced",
      }),
    ).toThrow(COMMAND_FAILED);
    expect(established.calls).toEqual([DEFAULT, SET]);

    const created = recorder(true);
    expect(() =>
      create({
        adsDataRedaction: true,
        command: created.command,
        mode: "advanced",
      }),
    ).toThrow(COMMAND_FAILED);
    expect(created.calls).toEqual([DEFAULT, SET]);
  });
});

// Around the defaults: a create refused after capture, before its defaults,
// still sends the all-denied default, and never the ads data redaction set; a
// create that throws once its defaults went out sends nothing more; and an
// establish that refuses an input built from one it returned keeps that
// input's dropped default for the create that follows.
describe("what a refusal sends around the defaults", () => {
  it("sends the denied default when create refuses after capture, before its defaults", () => {
    const { calls, command } = recorder();
    expect(() =>
      create(
        { adsDataRedaction: true, command, mode: "advanced" },
        {
          regionProfile: {
            optOutPurposeIds: ["analytics"],
            optOutRegions: ["EUROPE"],
          },
        },
      ),
    ).toThrow(new TypeError("Invalid region profile."));
    expect(calls).toEqual([DEFAULT]);
  });

  it("sends nothing more when create throws after its defaults went out", () => {
    const { calls, command } = recorder();
    expect(() =>
      create(
        { adsDataRedaction: true, command, mode: "advanced" },
        {
          onEnforcementReady: () => {
            throw new Error("The enforcement hook failed.");
          },
        },
      ),
    ).toThrow("The enforcement hook failed.");
    expect(calls).toEqual([DEFAULT, SET]);
  });

  it("keeps an established input's dropped default when establish refuses an input built from it", async () => {
    const { calls, command } = recorder();
    const google = establish({ command, mode: "advanced" });

    expect(() => establish({ ...google, mode: "advance" })).toThrow(INVALID);
    const client = create(google);
    await client.initialize();

    expect(calls).toEqual([DEFAULT]);
  });
});

// An input built from one establishAutoGoogleConsentDefaults returned holds
// that function's command, whose default has already gone out. A refused
// adsDataRedaction on such an input sends nothing through it, as a refusal of
// any other option does: the command keeps its drop for the create that
// follows, and no default reaches the site's command after a client's update.
describe("what a refused adsDataRedaction sends through an established command", () => {
  it.each([[1], ["true"]])(
    "keeps the dropped default when create refuses adsDataRedaction %j",
    async (adsDataRedaction) => {
      const { calls, command } = recorder();
      const google = establish({ command, mode: "advanced" });

      expect(() => create({ ...google, adsDataRedaction })).toThrow(
        BOOLEAN_ERROR,
      );
      const client = create(google);
      await client.initialize();

      expect(calls).toEqual([DEFAULT]);
    },
  );

  it("keeps the dropped default when establish refuses adsDataRedaction on an input built from it", async () => {
    const { calls, command } = recorder();
    const google = establish({ command, mode: "advanced" });

    expect(() => establish({ ...google, adsDataRedaction: "true" })).toThrow(
      BOOLEAN_ERROR,
    );
    const client = create(google);
    await client.initialize();

    expect(calls).toEqual([DEFAULT]);
  });

  it("sends no default after a client's update when a later create refuses adsDataRedaction", async () => {
    const { calls, command } = recorder();
    const google = establish({
      command,
      mapping: { adStorageResourceIds: ["ads"] },
      mode: "advanced",
    });
    const client = create(google, {
      persistence: {
        kind: "local-storage",
        storage: createMemoryStorage().storage,
      },
      resources: [{ id: "ads", serviceId: "ads-service" }],
    });
    await client.initialize();
    await client.acceptAll();
    expect(calls.at(-1)?.[1]).toBe("update");
    const sent = [...calls];

    expect(() => create({ ...google, adsDataRedaction: "true" })).toThrow(
      BOOLEAN_ERROR,
    );

    expect(calls).toEqual(sent);
  });
});

// Core auto refuses a non-boolean adsDataRedaction itself, where the
// broadcaster would, so both refuse the same values with the same error, and
// core auto sends one all-denied default either way: a value only the
// broadcaster refused would reach its refusal, and a second default would go
// out.
describe("core auto's adsDataRedaction check and the broadcaster's", () => {
  const refusal = (run: () => unknown): string | null => {
    try {
      run();
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  };

  it.each([
    [undefined],
    [true],
    [false],
    ["true"],
    ["false"],
    [1],
    [0],
    [null],
    [{}],
  ])("agree on %j, and core auto sends one default", (adsDataRedaction) => {
    const { calls, command } = recorder();
    const auto = refusal(() =>
      establish({ adsDataRedaction, command, mode: "advanced" }),
    );
    const broadcaster = refusal(() =>
      createGoogleConsentModeBroadcaster({
        adsDataRedaction,
        command: () => undefined,
        mode: "advanced",
      } as never),
    );

    expect(auto).toBe(broadcaster);
    expect(calls.filter((call) => call[1] === "default")).toEqual([DEFAULT]);
  });
});
