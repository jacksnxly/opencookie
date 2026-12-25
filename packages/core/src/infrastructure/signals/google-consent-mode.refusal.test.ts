import { describe, expect, it } from "vitest";

import { createGoogleConsentModeBroadcaster } from "../../infrastructure.js";

// Google's setup guide asks for the all-denied default before any other
// command, so a broadcaster that refuses its options first sends that default
// through its command, then throws the same error as before. Only the default
// goes out: no wait time and no ads data redaction setting. The command is
// read from an own data property and called with the options as its
// receiver, as a valid broadcaster calls it; a getter is never run, and a
// command that throws leaves the refusal's own error.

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
const BOOLEAN = new TypeError(
  "Consent Mode adsDataRedaction must be a boolean.",
);
const POSITIVE = new TypeError(
  "Consent Mode wait time must be a positive integer.",
);
const MODE = new TypeError("Consent Mode mode must be basic or advanced.");
const ADVANCED_ONLY = new TypeError(
  "Consent Mode wait time is only meaningful in advanced mode.",
);

function recorder() {
  const calls: unknown[][] = [];
  const receivers: unknown[] = [];
  const command = function (this: unknown, ...call: unknown[]): void {
    receivers.push(this);
    calls.push(call);
  };
  return { calls, command, receivers };
}

// Refused options carry values the types do not allow, so each one is passed
// through never.
function create(options: object) {
  return createGoogleConsentModeBroadcaster(options as never);
}

describe("a broadcaster that refuses its options", () => {
  it.each([
    ['mode "advance"', { mode: "advance" }, MODE],
    ['mode "Advanced"', { mode: "Advanced" }, MODE],
    ['mode ""', { mode: "" }, MODE],
    ["mode true", { mode: true }, MODE],
    ["mode null", { mode: null }, MODE],
    [
      'waitForUpdateMs 500 with mode "advance"',
      { mode: "advance", waitForUpdateMs: 500 },
      MODE,
    ],
    ['adsDataRedaction "true"', { adsDataRedaction: "true" }, BOOLEAN],
    ["adsDataRedaction 1", { adsDataRedaction: 1 }, BOOLEAN],
    ["adsDataRedaction null", { adsDataRedaction: null }, BOOLEAN],
    ["waitForUpdateMs 0", { mode: "advanced", waitForUpdateMs: 0 }, POSITIVE],
    ["waitForUpdateMs -1", { mode: "advanced", waitForUpdateMs: -1 }, POSITIVE],
    [
      "waitForUpdateMs 1.5",
      { mode: "advanced", waitForUpdateMs: 1.5 },
      POSITIVE,
    ],
    [
      "waitForUpdateMs NaN",
      { mode: "advanced", waitForUpdateMs: Number.NaN },
      POSITIVE,
    ],
    [
      "waitForUpdateMs 2 ** 53",
      { mode: "advanced", waitForUpdateMs: 2 ** 53 },
      POSITIVE,
    ],
    [
      'waitForUpdateMs "500"',
      { mode: "advanced", waitForUpdateMs: "500" },
      POSITIVE,
    ],
    [
      "waitForUpdateMs 500 in basic mode",
      { mode: "basic", waitForUpdateMs: 500 },
      ADVANCED_ONLY,
    ],
    [
      "waitForUpdateMs 500 with no mode",
      { waitForUpdateMs: 500 },
      ADVANCED_ONLY,
    ],
  ])("sends the all-denied default first for %s", (_name, options, error) => {
    const { calls, command } = recorder();

    expect(() => create({ ...options, command })).toThrow(error);
    expect(calls).toEqual([DEFAULT]);
  });

  it("keeps the mode it checked when a getter changes it", () => {
    const { command } = recorder();
    const modes = ["advanced", "advance"];
    const broadcaster = create({
      command,
      get mode() {
        return modes.shift();
      },
    });

    expect(broadcaster.mode).toBe("advanced");
  });

  it("sends neither the wait time nor the ads data redaction setting", () => {
    const { calls, command } = recorder();

    expect(() =>
      create({
        adsDataRedaction: true,
        command,
        mode: "basic",
        waitForUpdateMs: 500,
      }),
    ).toThrow(ADVANCED_ONLY);
    expect(calls).toEqual([DEFAULT]);
  });

  it("calls the command with the options as its receiver, as a valid broadcaster does", () => {
    const refused = recorder();
    const refusedOptions = { adsDataRedaction: 1, command: refused.command };
    expect(() => create(refusedOptions)).toThrow(BOOLEAN);

    const valid = recorder();
    const validOptions = { command: valid.command };
    expect(create(validOptions).establishDeniedDefaults()).toEqual({
      status: "sent",
    });

    expect(refused.receivers).toHaveLength(1);
    expect(refused.receivers[0]).toBe(refusedOptions);
    expect(valid.receivers).toHaveLength(1);
    expect(valid.receivers[0]).toBe(validOptions);
  });

  it("keeps its own error when the command throws", () => {
    let calls = 0;
    const command = () => {
      calls += 1;
      throw new Error("gtag is broken");
    };

    expect(() => create({ adsDataRedaction: 1, command })).toThrow(BOOLEAN);
    expect(calls).toBe(1);
  });

  it("never runs a getter for the command, and sends nothing then", () => {
    let reads = 0;
    const options = { adsDataRedaction: 1 };
    Object.defineProperty(options, "command", {
      enumerable: true,
      get() {
        reads += 1;
        return () => undefined;
      },
    });

    expect(() => create(options)).toThrow(BOOLEAN);
    expect(reads).toBe(0);
  });

  it.each([[undefined], ["gtag"], [{}]])(
    "keeps its own error when the command is %j",
    (command) => {
      expect(() => create({ adsDataRedaction: 1, command })).toThrow(BOOLEAN);
    },
  );
});

// The refusal reads only a command the options hold themselves. One they
// inherit, as from a class, gets nothing, like a getter.
describe("a refused broadcaster whose command is inherited", () => {
  it("sends nothing through it and keeps its own error", () => {
    const calls: unknown[][] = [];
    class Options {
      readonly adsDataRedaction = "true";
      command(...call: unknown[]): void {
        calls.push(call);
      }
    }

    expect(() => create(new Options())).toThrow(BOOLEAN);
    expect(calls).toEqual([]);
  });
});
