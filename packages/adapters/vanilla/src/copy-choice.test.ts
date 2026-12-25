import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import {
  bootstrapOpenCookie,
  bootstrapOpenCookieFromHead,
  createOpenCookieBrowserBinding,
  mountOpenCookie,
  VANILLA_COPY_DE,
  VANILLA_COPY_EN,
  type VanillaOpenCookieCopy,
} from "./index.js";
import { createTestClient } from "./index.test-helpers.js";

const DENIED_DEFAULT = [
  "consent",
  "default",
  {
    ad_personalization: "denied",
    ad_storage: "denied",
    ad_user_data: "denied",
    analytics_storage: "denied",
  },
];

// How a list of copies meets the page's <html lang> beyond the locked
// contract: the whole lookup ladder, a tag written with spaces, a restart for
// a new language, and every entry point refusing a list before it inserts or
// sends anything.

const copyIn = (lang: string): VanillaOpenCookieCopy => ({
  ...VANILLA_COPY_EN,
  lang,
  title: `Title in ${lang}`,
});

function page(lang?: string) {
  const window = new Window({ url: "https://www.example.test/" });
  if (lang !== undefined) {
    window.document.documentElement.setAttribute("lang", lang);
  }
  window.document.body.innerHTML = "<main></main>";
  return { document: window.document as unknown as Document, window };
}

function nothingInserted(document: Document) {
  return {
    root: document.querySelector(".oc-root"),
    style: document.querySelector("style[data-opencookie]"),
  };
}

function binding({ translated = false } = {}) {
  const defined = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "measure" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Measures page use.",
        id: "analytics",
        label: "Statistics",
        operationIds: ["measure"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["thirteen-months"],
        ...(translated
          ? {
              translations: [
                {
                  disclosure: "Misst die Nutzung der Seiten.",
                  label: "Statistik",
                  locale: "de",
                },
              ],
            }
          : {}),
      },
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "thirteen-months" }],
  });
  if (!defined.ok) throw new Error("Test policy must be valid.");
  const resources = defineResourcePolicy({
    policy: defined.policy,
    resources: [],
    services: [],
  });
  if (!resources.ok) throw new Error("Test resources must be valid.");
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: defined.policy,
    policyVersion: "policy-1",
  });
  return createOpenCookieBrowserBinding({
    createClient: (ports) =>
      createOpenCookie({
        consentDurationMs: 86_400_000,
        idGenerator: ports.idGenerator,
        now: ports.now,
        policyHistory: [snapshot],
        policySnapshot: snapshot,
        reconcile: async (effect, context) => {
          await ports.reconcile(effect, context);
        },
        resourcePolicy: resources.resourcePolicy,
        store: createLocalStorageDecisionStore({
          key: "opencookie.consent",
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: ports.storage,
        }),
      }),
  });
}

describe("the copy a page in a language is shown", () => {
  const copies = [VANILLA_COPY_EN, copyIn("zh"), copyIn("zh-Hant")];

  it.each([
    ["zh-Hant-TW", "zh-Hant"],
    ["ZH-hant-tw", "zh-Hant"],
    ["zh-Hans-CN", "zh"],
    ["zh-Hant-TW-x-private", "zh-Hant"],
    ["  zh-Hant  ", "zh-Hant"],
    ["zh Hant", "en"],
    ["-zh", "en"],
  ])("a page in %j shows the copy for %s", async (lang, expected) => {
    const { document, window } = page(lang);
    const mounted = mountOpenCookie({
      client: createTestClient(),
      copy: copies,
      document,
    });
    await mounted.ready;

    expect({
      lang: document.querySelector(".oc-root")?.getAttribute("lang"),
      title: document.querySelector(".oc-bar-title")?.textContent,
    }).toEqual({
      lang: expected,
      title: expected === "en" ? VANILLA_COPY_EN.title : `Title in ${expected}`,
    });
    mounted.destroy();
    window.close();
  });

  it("shows the German purpose text on a de-AT page through the binding's mount", async () => {
    const { document, window } = page("de-AT");
    const mounted = binding({ translated: true }).mount({
      copy: [VANILLA_COPY_EN, VANILLA_COPY_DE],
      document,
    });
    await mounted.ready;
    const title = document.querySelector(".oc-bar-title")?.textContent;
    document
      .querySelector<HTMLButtonElement>('[data-oc-action="settings"]')
      ?.click();

    expect({
      purpose: document.querySelector("label.oc-purpose strong")?.textContent,
      title,
    }).toEqual({ purpose: "Statistik", title: VANILLA_COPY_DE.title });
    mounted.destroy();
    window.close();
  });

  it("follows a new <html lang> only when OpenCookie starts again", async () => {
    const { document, window } = page("en");
    const copy = [VANILLA_COPY_EN, VANILLA_COPY_DE];
    const english = bootstrapOpenCookie({ copy, document });
    await english.ready;
    document.documentElement.setAttribute("lang", "de");
    document
      .querySelector<HTMLButtonElement>('[data-oc-action="settings"]')
      ?.click();

    expect(document.querySelector(".oc-title")?.textContent).toBe(
      VANILLA_COPY_EN.title,
    );
    english.destroy();

    const german = bootstrapOpenCookie({ copy, document });
    await german.ready;

    expect(document.querySelector(".oc-bar-title")?.textContent).toBe(
      VANILLA_COPY_DE.title,
    );
    german.destroy();
    window.close();
  });
});

describe("the English copy OpenCookie ships", () => {
  it("keeps VANILLA_COPY_EN frozen", () => {
    expect(Object.isFrozen(VANILLA_COPY_EN)).toBe(true);
  });
});

describe("a list every entry point refuses before it inserts anything", () => {
  const withGetter = Object.defineProperty({ ...VANILLA_COPY_DE }, "title", {
    get: () => VANILLA_COPY_DE.title,
  });
  const refusals: [string, readonly unknown[], RegExp][] = [
    ["an empty list", [], /^copy must list at least one copy\.$/u],
    [
      "an entry that is not a copy",
      [VANILLA_COPY_EN, null],
      /^copy\[1\] must be an object/u,
    ],
    [
      "a text behind a getter",
      [withGetter],
      /^copy\[0\]\.title must be a non-blank string\.$/u,
    ],
    [
      "a language of four letters",
      [copyIn("abcd")],
      /^copy\[0\]\.lang "abcd" is not a language tag/u,
    ],
    [
      "a subtag longer than eight characters",
      [copyIn("de-Rheinland")],
      /^copy\[0\]\.lang "de-Rheinland" is not a language tag/u,
    ],
    [
      "a tag that ends in one character",
      [copyIn("en-a")],
      /^copy\[0\]\.lang "en-a" is not a language tag/u,
    ],
    [
      "one language written in two cases",
      [VANILLA_COPY_EN, copyIn("de-AT"), copyIn("de-at")],
      /^copy\[2\]\.lang "de-at" repeats copy\[1\]\.lang "de-AT"/u,
    ],
  ];

  it.each(refusals)("mountOpenCookie refuses %s", (_, copy, message) => {
    const { document, window } = page("de");

    expect(() =>
      mountOpenCookie({
        client: createTestClient(),
        copy: copy as readonly VanillaOpenCookieCopy[],
        document,
      }),
    ).toThrow(message);
    expect(nothingInserted(document)).toEqual({ root: null, style: null });
    window.close();
  });

  it.each(refusals)(
    "the binding's mount refuses %s and stays free to mount",
    async (_, copy, message) => {
      const { document, window } = page("de");
      const site = binding();

      expect(() =>
        site.mount({
          copy: copy as readonly VanillaOpenCookieCopy[],
          document,
        }),
      ).toThrow(message);
      expect(nothingInserted(document)).toEqual({ root: null, style: null });

      const mounted = site.mount({ document });
      await mounted.ready;
      expect(document.querySelector(".oc-bar-title")?.textContent).toBe(
        VANILLA_COPY_EN.title,
      );
      mounted.destroy();
      window.close();
    },
  );

  it.each(refusals)(
    "bootstrapOpenCookieFromHead refuses %s after only the denied Consent Mode default",
    async (_, copy, message) => {
      const { document, window } = page("de");
      const calls: unknown[][] = [];

      await expect(
        bootstrapOpenCookieFromHead({
          copy: copy as readonly VanillaOpenCookieCopy[],
          document,
          googleConsentMode: {
            command: (...call: unknown[]) => calls.push(call),
            mapping: { analyticsStorageResourceIds: [] },
            mode: "basic",
          },
        }),
      ).rejects.toThrow(message);
      expect(calls).toEqual([DENIED_DEFAULT]);
      expect(nothingInserted(document)).toEqual({ root: null, style: null });
      window.close();
    },
  );
});
