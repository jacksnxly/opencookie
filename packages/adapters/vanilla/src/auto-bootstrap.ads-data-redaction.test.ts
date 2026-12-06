import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import {
  startAutoBootstrap,
  startAutoBootstrapInTurns,
} from "./auto-bootstrap.js";

// The drop-in reads data-oc-google-ads-data-redaction. "true" sends
// gtag("set", "ads_data_redaction", true) right after the denied default.
// "false", a blank value and no attribute leave it off. Any other value is
// refused once the denied default is sent, so Google keeps that default; the
// direct start refuses it before Google is called. The attribute without
// consent mode and an invalid mode are refused after the denied default too;
// a missing gtag is refused with nothing sent, since there is nothing to
// call. A set call that throws stops the drop-in before anything optional
// runs.

function idGenerator(): (kind: "record" | "transition") => string {
  let sequence = 0;
  return (kind) => `${kind}-${String(++sequence)}`;
}

async function settleDom(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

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
const VALUE_ERROR = new TypeError(
  'data-oc-google-ads-data-redaction must be either "true" or "false".',
);
const REQUIRES_MODE = new TypeError(
  "Google ads data redaction requires data-oc-google-consent-mode.",
);
const COMMAND_FAILED =
  "Google Consent Mode defaults failed with status command-failed.";

function openPage(
  options: {
    readonly failSet?: boolean;
    readonly includeConsentMode?: boolean;
    readonly includeGtag?: boolean;
    readonly mapAdStorage?: boolean;
    readonly mode?: string;
    readonly redaction?: string;
  } = {},
) {
  const includeConsentMode = options.includeConsentMode !== false;
  const includeGtag = options.includeGtag !== false;
  const mapAdStorage = options.mapAdStorage !== false;
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  const resource = document.createElement("script");
  resource.type = "text/plain";
  resource.dataset["ocCategory"] = "advertising";
  resource.dataset["ocResource"] = "ads";
  resource.dataset["src"] = "https://tracker.example.test/ads.js";
  const script = document.createElement("script");
  script.dataset["ocPurposeId"] = "advertising";
  script.dataset["ocPurposeLabel"] = "Advertising";
  script.dataset["ocPurposeDescription"] =
    "Understand which advertisements were useful.";
  if (includeConsentMode) {
    script.setAttribute(
      "data-oc-google-consent-mode",
      options.mode ?? "advanced",
    );
  }
  if (mapAdStorage) {
    script.setAttribute("data-oc-google-ad-storage-resource", "ads");
  }
  if (options.redaction !== undefined) {
    script.setAttribute("data-oc-google-ads-data-redaction", options.redaction);
  }
  document.head.append(resource, script);
  const googleCalls: unknown[][] = [];
  const gtag = (...call: unknown[]): void => {
    googleCalls.push(call);
    if (options.failSet === true && call[0] === "set") {
      throw new Error("The tag refused the call.");
    }
  };
  if (includeGtag) {
    Object.assign(window, { gtag });
  }
  const runtime = {
    idGenerator: idGenerator(),
    now: () => 1_700_000_000_000,
    storage: window.localStorage,
  };
  return { document, googleCalls, runtime, script, window };
}

async function acceptAndRead(
  started: Awaited<ReturnType<typeof startAutoBootstrapInTurns>>,
  googleCalls: unknown[][],
): Promise<void> {
  await started.ready;
  await started.client.acceptAll();
  await settleDom();
  expect(googleCalls).toEqual([DEFAULT, SET, UPDATE]);
  started.destroy();
}

describe("ads data redaction on the drop-in", () => {
  it('sends the set with the default when started in turns with "true"', async () => {
    const { document, googleCalls, runtime, script, window } = openPage({
      redaction: "true",
    });
    const starting = startAutoBootstrapInTurns(document, script, runtime);
    try {
      expect(googleCalls).toEqual([DEFAULT, SET]);
      const started = await starting;
      await started.ready;
      expect(googleCalls).toEqual([DEFAULT, SET]);
      await acceptAndRead(started, googleCalls);
    } finally {
      await starting.then(
        (started) => {
          started.destroy();
        },
        () => undefined,
      );
      window.close();
    }
  });

  it('sends the set with the default when started directly with "true"', async () => {
    const { document, googleCalls, runtime, script, window } = openPage({
      redaction: "true",
    });
    const started = startAutoBootstrap(document, script, runtime);
    try {
      expect(googleCalls).toEqual([DEFAULT, SET]);
      await started.ready;
      expect(googleCalls).toEqual([DEFAULT, SET]);
      await started.client.acceptAll();
      await settleDom();
      expect(googleCalls).toEqual([DEFAULT, SET, UPDATE]);
    } finally {
      started.destroy();
      window.close();
    }
  });

  it.each([
    ["false", "false"],
    ["a blank value", ""],
    ["no attribute", undefined],
  ] as const)(
    "sends the default and the update, and no set, for %s",
    async (_label, redaction) => {
      const { document, googleCalls, runtime, script, window } = openPage(
        redaction === undefined ? {} : { redaction },
      );
      const starting = startAutoBootstrapInTurns(document, script, runtime);
      try {
        const started = await starting;
        await started.ready;
        expect(googleCalls).toEqual([DEFAULT]);
        await started.client.acceptAll();
        await settleDom();
        expect(googleCalls).toEqual([DEFAULT, UPDATE]);
      } finally {
        await starting.then(
          (started) => {
            started.destroy();
          },
          () => undefined,
        );
        window.close();
      }
    },
  );

  it.each(["yes", "TRUE", "1", "on"])(
    "sends the denied default, then refuses %j",
    async (redaction) => {
      const { document, googleCalls, runtime, script, window } = openPage({
        redaction,
      });
      let starting: ReturnType<typeof startAutoBootstrapInTurns> | undefined;
      try {
        expect(() => {
          const launched = startAutoBootstrapInTurns(document, script, runtime);
          starting = launched;
          return launched;
        }).toThrow(VALUE_ERROR);
        expect(googleCalls).toEqual([DEFAULT]);
        expect(
          document.querySelectorAll("[data-oc-active-resource]"),
        ).toHaveLength(0);
      } finally {
        if (starting !== undefined) {
          await starting.then(
            (started) => {
              started.destroy();
            },
            () => undefined,
          );
        }
        window.close();
      }
    },
  );

  it.each(["true", "false", "yes"])(
    "sends the denied default, then refuses %j without consent mode",
    async (redaction) => {
      const { document, googleCalls, runtime, script, window } = openPage({
        includeConsentMode: false,
        mapAdStorage: false,
        redaction,
      });
      let starting: ReturnType<typeof startAutoBootstrapInTurns> | undefined;
      try {
        expect(() => {
          const launched = startAutoBootstrapInTurns(document, script, runtime);
          starting = launched;
          return launched;
        }).toThrow(REQUIRES_MODE);
        expect(googleCalls).toEqual([DEFAULT]);
      } finally {
        if (starting !== undefined) {
          await starting.then(
            (started) => {
              started.destroy();
            },
            () => undefined,
          );
        }
        window.close();
      }
    },
  );

  it('sends the denied default, then refuses mode "advance" before it reads ads data redaction "yes"', async () => {
    const { document, googleCalls, runtime, script, window } = openPage({
      mode: "advance",
      redaction: "yes",
    });
    let starting: ReturnType<typeof startAutoBootstrapInTurns> | undefined;
    try {
      expect(() => {
        const launched = startAutoBootstrapInTurns(document, script, runtime);
        starting = launched;
        return launched;
      }).toThrow(
        new TypeError(
          'data-oc-google-consent-mode must be either "basic" or "advanced".',
        ),
      );
      expect(googleCalls).toEqual([DEFAULT]);
    } finally {
      if (starting !== undefined) {
        await starting.then(
          (started) => {
            started.destroy();
          },
          () => undefined,
        );
      }
      window.close();
    }
  });

  it('refuses a missing gtag before it reads ads data redaction "yes"', async () => {
    const { document, googleCalls, runtime, script, window } = openPage({
      includeGtag: false,
      redaction: "yes",
    });
    let starting: ReturnType<typeof startAutoBootstrapInTurns> | undefined;
    try {
      expect(() => {
        const launched = startAutoBootstrapInTurns(document, script, runtime);
        starting = launched;
        return launched;
      }).toThrow(
        new TypeError(
          "Google Consent Mode requires a gtag command function before OpenCookie starts.",
        ),
      );
      expect(googleCalls).toEqual([]);
    } finally {
      if (starting !== undefined) {
        await starting.then(
          (started) => {
            started.destroy();
          },
          () => undefined,
        );
      }
      window.close();
    }
  });

  it('refuses "yes" from the direct start and sends nothing', () => {
    const { document, googleCalls, runtime, script, window } = openPage({
      redaction: "yes",
    });
    let started: ReturnType<typeof startAutoBootstrap> | undefined;
    try {
      expect(() => {
        started = startAutoBootstrap(document, script, runtime);
      }).toThrow(VALUE_ERROR);
      expect(googleCalls).toEqual([]);
    } finally {
      started?.destroy();
      window.close();
    }
  });

  it("does not start when the set call throws", async () => {
    const { document, googleCalls, runtime, script, window } = openPage({
      failSet: true,
      redaction: "true",
    });
    let starting: ReturnType<typeof startAutoBootstrapInTurns> | undefined;
    try {
      expect(() => {
        const launched = startAutoBootstrapInTurns(document, script, runtime);
        starting = launched;
        return launched;
      }).toThrow(COMMAND_FAILED);
      expect(googleCalls.filter(([command]) => command === "set")).toEqual([
        SET,
      ]);
      expect(
        document.querySelectorAll("[data-oc-active-resource]"),
      ).toHaveLength(0);
    } finally {
      if (starting !== undefined) {
        await starting.then(
          (started) => {
            started.destroy();
          },
          () => undefined,
        );
      }
      window.close();
    }
  });
});

// The drop-in's later task builds the client with the input it established,
// whose default already went out. A refusal there, such as an opt-out region
// list that core refuses, sends Google nothing more.
describe("a refusal in the drop-in's later task", () => {
  it.each([
    ["no ads data redaction", undefined, [DEFAULT]],
    ['ads data redaction "true"', "true", [DEFAULT, SET]],
  ] as const)(
    "sends Google nothing after the defaults, with %s",
    async (_label, redaction, expected) => {
      const { document, googleCalls, runtime, script, window } = openPage(
        redaction === undefined ? {} : { redaction },
      );
      script.dataset["ocGpcPurposeId"] = "advertising";
      script.dataset["ocOptOutRegions"] = "\u0000";
      try {
        await expect(
          startAutoBootstrapInTurns(document, script, runtime),
        ).rejects.toThrow(new TypeError("Invalid region profile."));
        expect(googleCalls).toEqual(expected);
      } finally {
        window.close();
      }
    },
  );
});
