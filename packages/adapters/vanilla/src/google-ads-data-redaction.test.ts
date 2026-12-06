import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import {
  bootstrapOpenCookie,
  bootstrapOpenCookieFromHead,
  type VanillaGoogleConsentModeOptions,
} from "./index.js";

// A site that asks for ads_data_redaction gets it right after the denied
// default, from <head> too, before the tag manager's own commands, and a
// bootstrap whose setting failed starts nothing.

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: ["advertising", "analytics"].map((id) => ({
    dataCategoryIds: ["usage-event"],
    disclosure: `Uses ${id}.`,
    id,
    operationIds: ["measure"],
    providerIds: ["site-operator"],
    recipientIds: ["site-operator"],
    retentionIds: ["thirteen-months"],
  })) as unknown as PolicyDefinition["purposes"],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

const PURPOSES = {
  adPersonalizationPurposeIds: ["advertising"],
  adStoragePurposeIds: ["advertising"],
  adUserDataPurposeIds: ["advertising"],
  analyticsStoragePurposeIds: ["analytics"],
};

const DENIED = {
  ad_personalization: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  analytics_storage: "denied",
};
const DEFAULT = ["consent", "default", DENIED];
const SET = ["set", "ads_data_redaction", true];

function recorder(fails: (call: readonly unknown[]) => boolean = () => false) {
  const calls: unknown[][] = [];
  const gtag = (...call: unknown[]): void => {
    calls.push(call);
    if (fails(call)) throw new Error("The tag refused the call.");
  };
  return { calls, gtag };
}

function parsedPage() {
  const window = new Window({ url: "https://shop.example.test/" });
  return { document: window.document as unknown as Document, window };
}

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

describe("ads_data_redaction through the bootstrap", () => {
  it("is sent right after the default, once, and grants still follow", async () => {
    const { calls, gtag } = recorder();
    const { document, window } = parsedPage();
    const googleConsentMode = {
      adsDataRedaction: true,
      command: gtag,
      purposeMapping: PURPOSES,
    } satisfies VanillaGoogleConsentModeOptions;

    const started = bootstrapOpenCookie({
      document,
      googleConsentMode,
      policyDefinition: POLICY,
    });
    expect(calls.slice(0, 2)).toEqual([DEFAULT, SET]);
    await started.ready;

    await started.client.acceptAll();
    expect(calls.at(-1)).toEqual([
      "consent",
      "update",
      {
        ad_personalization: "granted",
        ad_storage: "granted",
        ad_user_data: "granted",
        analytics_storage: "granted",
      },
    ]);
    expect(calls.filter(([command]) => command === "set")).toEqual([SET]);
    started.destroy();
    window.close();
  });

  it("is sent from <head> before a later head script", async () => {
    const { calls, gtag } = recorder();
    const { document, finishParsing, window } = parsingHead();

    const starting = bootstrapOpenCookieFromHead({
      document,
      googleConsentMode: {
        adsDataRedaction: true,
        command: gtag,
        purposeMapping: PURPOSES,
      },
      policyDefinition: POLICY,
      storage: window.localStorage,
    });
    gtag("config", "AW-000000000");

    expect(calls).toEqual([DEFAULT, SET, ["config", "AW-000000000"]]);
    finishParsing();
    const started = await starting;
    await started.ready;
    expect(calls.filter(([command]) => command === "set")).toEqual([SET]);
    started.destroy();
    window.close();
  });

  it("is not sent unless asked for", async () => {
    const { calls, gtag } = recorder();
    const { document, window } = parsedPage();

    const started = bootstrapOpenCookie({
      document,
      googleConsentMode: { command: gtag, purposeMapping: PURPOSES },
      policyDefinition: POLICY,
    });
    await started.ready;

    expect(calls).toEqual([DEFAULT]);
    started.destroy();
    window.close();
  });

  it("starts nothing when the setting fails", async () => {
    const { calls, gtag } = recorder((call) => call[0] === "set");
    const { document, window } = parsedPage();
    const options = {
      document,
      googleConsentMode: {
        adsDataRedaction: true,
        command: gtag,
        purposeMapping: PURPOSES,
      },
      policyDefinition: POLICY,
    } as const;

    expect(() => bootstrapOpenCookie(options)).toThrow(
      "Google Consent Mode defaults failed with status command-failed.",
    );
    await expect(bootstrapOpenCookieFromHead(options)).rejects.toThrow(
      "Google Consent Mode defaults failed with status command-failed.",
    );
    expect(calls.filter(([command]) => command === "consent")).toEqual([
      DEFAULT,
      DEFAULT,
    ]);
    expect(document.querySelector("[data-oc-root]")).toBeNull();
    window.close();
  });

  it.each([["true"], [1]])(
    "sends the all-denied default, then refuses adsDataRedaction %j",
    (value) => {
      const { calls, gtag } = recorder();
      const { document, window } = parsedPage();

      expect(() =>
        bootstrapOpenCookie({
          document,
          googleConsentMode: {
            adsDataRedaction: value,
            command: gtag,
            purposeMapping: PURPOSES,
          } as never,
          policyDefinition: POLICY,
        }),
      ).toThrow(
        new TypeError("Consent Mode adsDataRedaction must be a boolean."),
      );
      expect(calls).toEqual([DEFAULT]);
      expect(document.querySelector("[data-oc-root]")).toBeNull();
      window.close();
    },
  );

  it('sends the all-denied default from <head>, then rejects adsDataRedaction "true"', async () => {
    const { calls, gtag } = recorder();
    const { document, window } = parsedPage();

    await expect(
      bootstrapOpenCookieFromHead({
        document,
        googleConsentMode: {
          adsDataRedaction: "true",
          command: gtag,
          purposeMapping: PURPOSES,
        } as never,
        policyDefinition: POLICY,
      }),
    ).rejects.toThrow(
      new TypeError("Consent Mode adsDataRedaction must be a boolean."),
    );
    expect(calls).toEqual([DEFAULT]);
    expect(document.querySelector("[data-oc-root]")).toBeNull();
    window.close();
  });
});
