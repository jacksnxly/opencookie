import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import {
  bootstrapOpenCookie,
  bootstrapOpenCookieFromHead,
  type BootstrapOpenCookieOptions,
  type VanillaGoogleConsentModeOptions,
} from "./index.js";

// The bootstrap hands its googleConsentMode option to the Consent Mode
// broadcaster, so a wait time the broadcaster refuses still sends the
// all-denied default first, from <head> too, and the bootstrap starts nothing.

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    {
      dataCategoryIds: ["usage-event"],
      disclosure: "Uses analytics.",
      id: "analytics",
      operationIds: ["measure"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["thirteen-months"],
    },
  ] as unknown as PolicyDefinition["purposes"],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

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
const POSITIVE = new TypeError(
  "Consent Mode wait time must be a positive integer.",
);
const ADVANCED_ONLY = new TypeError(
  "Consent Mode wait time is only meaningful in advanced mode.",
);

function recorder() {
  const calls: unknown[][] = [];
  const gtag = (...call: unknown[]): void => {
    calls.push(call);
  };
  return { calls, gtag };
}

function parsedPage() {
  const window = new Window({ url: "https://shop.example.test/" });
  return { document: window.document as unknown as Document, window };
}

const REFUSED = [
  ["0 in advanced mode", { mode: "advanced", waitForUpdateMs: 0 }, POSITIVE],
  ["500 in basic mode", { mode: "basic", waitForUpdateMs: 500 }, ADVANCED_ONLY],
  ["500 with no mode", { waitForUpdateMs: 500 }, ADVANCED_ONLY],
] as const;

describe("a Consent Mode wait time the bootstrap refuses", () => {
  it.each(REFUSED)(
    "sends the all-denied default, then refuses a wait time of %s",
    (_label, options, error) => {
      const { calls, gtag } = recorder();
      const { document, window } = parsedPage();

      expect(() =>
        bootstrapOpenCookie({
          document,
          googleConsentMode: {
            ...options,
            command: gtag,
            purposeMapping: { analyticsStoragePurposeIds: ["analytics"] },
          },
          policyDefinition: POLICY,
        }),
      ).toThrow(error);
      expect(calls).toEqual([DEFAULT]);
      expect(document.querySelector("[data-oc-root]")).toBeNull();
      window.close();
    },
  );

  it.each(REFUSED)(
    "sends the all-denied default from <head>, then rejects a wait time of %s",
    async (_label, options, error) => {
      const { calls, gtag } = recorder();
      const { document, window } = parsedPage();

      await expect(
        bootstrapOpenCookieFromHead({
          document,
          googleConsentMode: {
            ...options,
            command: gtag,
            purposeMapping: { analyticsStoragePurposeIds: ["analytics"] },
          },
          policyDefinition: POLICY,
        }),
      ).rejects.toThrow(error);
      expect(calls).toEqual([DEFAULT]);
      expect(document.querySelector("[data-oc-root]")).toBeNull();
      window.close();
    },
  );
});

/** A page whose parser is still in <head>: no body, readyState "loading". */
function parsingHead() {
  const { document, window } = parsedPage();
  document.body.remove();
  let readyState: DocumentReadyState = "loading";
  Object.defineProperty(document, "readyState", {
    configurable: true,
    get: () => readyState,
  });
  const finishParsing = () => {
    document.documentElement.append(document.createElement("body"));
    readyState = "interactive";
    document.dispatchEvent(
      new window.Event("DOMContentLoaded") as unknown as Event,
    );
  };
  return { document, finishParsing, window };
}

// From <head>, the default goes out in the calling task, before any later
// script, also when the wait time is then refused.
describe("a wait time refused from <head> while the page is parsing", () => {
  it("sends the all-denied default in the calling task, then rejects", async () => {
    const { calls, gtag } = recorder();
    const { document, finishParsing, window } = parsingHead();

    const started = bootstrapOpenCookieFromHead({
      document,
      googleConsentMode: {
        command: gtag,
        purposeMapping: { analyticsStoragePurposeIds: ["analytics"] },
        waitForUpdateMs: 500,
      },
      policyDefinition: POLICY,
    });
    expect(calls).toEqual([DEFAULT]);
    finishParsing();

    await expect(started).rejects.toThrow(ADVANCED_ONLY);
    expect(calls).toEqual([DEFAULT]);
    expect(document.querySelector("[data-oc-root]")).toBeNull();
    window.close();
  });
});

// Google applies no restriction to a consent type nobody has set. So a start
// that is refused for any reason, not only for its Consent Mode options, sends
// the all-denied default first.
const MAPPED = { analyticsStoragePurposeIds: ["analytics"] };
const OTHER_REFUSALS: readonly (readonly [
  string,
  Partial<BootstrapOpenCookieOptions>,
  Partial<VanillaGoogleConsentModeOptions>,
  string,
])[] = [
  ["no mapping", {}, {}, "exactly one of mapping and purposeMapping"],
  [
    "both mappings",
    {},
    { mapping: {}, purposeMapping: MAPPED },
    "exactly one of mapping and purposeMapping",
  ],
  [
    "a mapping with an invalid identifier",
    {},
    { mapping: { analyticsStorageResourceIds: ["track\u200Ber"] } },
    "resource mapping is invalid",
  ],
  [
    "a blank policy version",
    { policyVersion: " " },
    { purposeMapping: MAPPED },
    "Policy version cannot be blank.",
  ],
  [
    "a consent duration of 0",
    { consentDurationMs: 0 },
    { purposeMapping: MAPPED },
    "Consent duration must be a positive safe integer.",
  ],
  [
    "a signal for an unknown purpose",
    { globalPrivacyControl: { purposeIds: ["unknown"] } },
    { purposeMapping: MAPPED },
    "globalPrivacyControl.purposeIds must name purposes of the policy.",
  ],
  [
    "a link that is not one",
    { links: [{ href: "", label: "" }] },
    { purposeMapping: MAPPED },
    "link",
  ],
];

describe("a start the bootstrap refuses for another reason", () => {
  it.each(OTHER_REFUSALS)(
    "sends one all-denied default, then refuses %s",
    async (_label, options, google, message) => {
      for (const start of [
        async (configured: BootstrapOpenCookieOptions) => {
          await Promise.resolve();
          return bootstrapOpenCookie(configured);
        },
        bootstrapOpenCookieFromHead,
      ]) {
        const { calls, gtag } = recorder();
        const { document, window } = parsedPage();

        await expect(
          start({
            document,
            googleConsentMode: { ...google, command: gtag },
            policyDefinition: POLICY,
            ...options,
          }),
        ).rejects.toThrow(message);
        expect(calls).toEqual([DEFAULT]);
        expect(document.querySelector("[data-oc-root]")).toBeNull();
        window.close();
      }
    },
  );

  it("sends the default when bootstrapOpenCookie runs before the body exists", () => {
    const { calls, gtag } = recorder();
    const { document, window } = parsingHead();

    expect(() =>
      bootstrapOpenCookie({
        document,
        googleConsentMode: { command: gtag, purposeMapping: MAPPED },
        policyDefinition: POLICY,
      }),
    ).toThrow("requires a browser document with a body");
    expect(calls).toEqual([DEFAULT]);
    window.close();
  });

  it("calls nothing where there is no page", async () => {
    const { calls, gtag } = recorder();
    const options = {
      googleConsentMode: { command: gtag, purposeMapping: MAPPED },
      policyDefinition: POLICY,
    };

    expect(() => bootstrapOpenCookie(options)).toThrow(
      "requires a browser document",
    );
    await expect(bootstrapOpenCookieFromHead(options)).rejects.toThrow(
      "requires a browser document",
    );
    expect(calls).toEqual([]);
  });

  it.each([
    ["is missing", undefined],
    [
      "throws",
      () => {
        throw new Error("gtag is not ready");
      },
    ],
  ])(
    "names a command that %s before the other fault",
    async (_label, command) => {
      const { document, window } = parsedPage();
      const options = {
        document,
        googleConsentMode: { command, purposeMapping: MAPPED },
        policyDefinition: POLICY,
        policyVersion: " ",
      } as unknown as BootstrapOpenCookieOptions;
      const message =
        "Google Consent Mode defaults failed with status command-failed.";

      expect(() => bootstrapOpenCookie(options)).toThrow(message);
      await expect(bootstrapOpenCookieFromHead(options)).rejects.toThrow(
        message,
      );
      window.close();
    },
  );

  it("starts on the page it found, whatever the command does to the options", async () => {
    for (const start of [bootstrapOpenCookie, bootstrapOpenCookieFromHead]) {
      const first = parsedPage();
      const other = parsedPage();
      const options = {
        document: first.document,
        googleConsentMode: {
          command: () => {
            options.document = other.document;
          },
          purposeMapping: MAPPED,
        },
        policyDefinition: POLICY,
      };

      const started = await start(options);
      await started.ready;
      expect(first.document.querySelector("[data-oc-root]")).not.toBeNull();
      expect(other.document.querySelector("[data-oc-root]")).toBeNull();
      started.destroy();
      first.window.close();
      other.window.close();
    }
  });
});
