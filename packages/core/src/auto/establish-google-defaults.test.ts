import { describe, expect, it } from "vitest";

import {
  createAutoOpenCookieFactory,
  establishAutoGoogleConsentDefaults,
  type AutoOpenCookieGoogleInput,
} from "../auto.js";
import { createSequentialIdGenerator } from "./auto-product-test-fixtures.test-helper.js";

// The drop-in has to send the Consent Mode default in the script's own task,
// before any later page script can measure, but building the factory and the
// client in that task is what makes it long on a cold browser. These cases
// pin the part that lets a caller send the default first and build later.
describe("establishing the Google Consent Mode defaults ahead of the factory", () => {
  it("sends the denied defaults at once, and create does not repeat them", async () => {
    const calls: unknown[][] = [];
    const google = establishAutoGoogleConsentDefaults({
      command: (...call: unknown[]) => {
        calls.push(call);
      },
      mode: "basic",
    });

    expect(calls).toEqual([
      [
        "consent",
        "default",
        {
          ad_personalization: "denied",
          ad_storage: "denied",
          ad_user_data: "denied",
          analytics_storage: "denied",
        },
      ],
    ]);

    const client = createAutoOpenCookieFactory({
      consentDurationMs: 60_000,
    }).create({
      google,
      idGenerator: createSequentialIdGenerator(),
      now: () => 1_000,
      persistence: { kind: "unavailable" },
    });
    await client.initialize();
    expect(calls).toHaveLength(1);

    // Only the one repeated default is dropped; updates still reach Google.
    const granted = {
      ad_personalization: "denied",
      ad_storage: "denied",
      ad_user_data: "denied",
      analytics_storage: "granted",
    } as const;
    google.command("consent", "update", granted);
    expect(calls.slice(1)).toEqual([["consent", "update", granted]]);
  });

  it("refuses an input the runtime options would refuse", () => {
    expect(() =>
      establishAutoGoogleConsentDefaults({
        command: () => undefined,
        mode: "strict",
      } as never),
    ).toThrow(new TypeError("Invalid auto consent runtime options."));
  });

  it("fails loudly when the command cannot send the defaults", () => {
    expect(() =>
      establishAutoGoogleConsentDefaults({
        command: () => {
          throw new Error("gtag is broken");
        },
        mode: "basic",
      }),
    ).toThrow(/Consent Mode defaults failed/u);
  });
});

// When create refuses before its defaults, the all-denied default goes out
// through the Google input's command, read from an own data property and
// called with that input as its receiver, as a valid input's command is. An
// input from establishAutoGoogleConsentDefaults already sent its default, so
// nothing goes through its command then, and its one dropped default is kept
// for the create that follows.
describe("the denied default when create refuses", () => {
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
  const INVALID = new TypeError("Invalid auto consent runtime options.");

  function recorder() {
    const calls: unknown[][] = [];
    const receivers: unknown[] = [];
    const command = function (this: unknown, ...call: unknown[]): void {
      receivers.push(this);
      calls.push(call);
    };
    return { calls, command, receivers };
  }

  // Keys in extra that create does not know reach it unchecked, as from
  // JavaScript.
  function createWith(google: AutoOpenCookieGoogleInput, extra: object = {}) {
    return createAutoOpenCookieFactory({ consentDurationMs: 60_000 }).create({
      google,
      idGenerator: createSequentialIdGenerator(),
      now: () => 1_000,
      persistence: { kind: "unavailable" },
      ...extra,
    });
  }

  it("keeps an established input's dropped default for the create after a refused one", async () => {
    const { calls, command } = recorder();
    const google = establishAutoGoogleConsentDefaults({
      command,
      mode: "advanced",
    });

    expect(() => createWith(google, { surprise: true })).toThrow(INVALID);
    const client = createWith(google);
    await client.initialize();

    expect(calls).toEqual([DEFAULT]);
  });

  it("calls a refused input's command with that input as its receiver, as a valid one is", () => {
    const { calls, command, receivers } = recorder();
    const refused = { command, mode: "advance" };
    const valid = { command, mode: "basic" } as const;

    expect(() => establishAutoGoogleConsentDefaults(refused as never)).toThrow(
      INVALID,
    );
    expect(() => createWith(refused as never)).toThrow(INVALID);
    establishAutoGoogleConsentDefaults(valid);

    expect(calls).toEqual([DEFAULT, DEFAULT, DEFAULT]);
    expect(receivers).toHaveLength(3);
    expect(receivers[0]).toBe(refused);
    expect(receivers[1]).toBe(refused);
    expect(receivers[2]).toBe(valid);
  });

  it("never runs a getter for create's google option, and sends nothing then", () => {
    const { calls, command } = recorder();
    let reads = 0;
    const options = {
      idGenerator: createSequentialIdGenerator(),
      now: () => 1_000,
      persistence: { kind: "unavailable" },
    };
    Object.defineProperty(options, "google", {
      enumerable: true,
      get: () => {
        reads += 1;
        return { command, mode: "advanced" };
      },
    });

    expect(() =>
      createAutoOpenCookieFactory({ consentDurationMs: 60_000 }).create(
        options as never,
      ),
    ).toThrow(INVALID);
    expect(reads).toBe(0);
    expect(calls).toEqual([]);
  });

  it("keeps the refusal's own error when create's options are a revoked proxy", () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();

    expect(() =>
      createAutoOpenCookieFactory({ consentDurationMs: 60_000 }).create(
        proxy as never,
      ),
    ).toThrow(INVALID);
  });
});
