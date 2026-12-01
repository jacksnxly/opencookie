import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import {
  bootstrapOpenCookie,
  createOpenCookieBrowserBinding,
  VANILLA_COPY_DE,
  VANILLA_COPY_EN,
  type VanillaOpenCookieCopy,
} from "./index.js";

// A site in several languages passes the copy for each one, including
// languages OpenCookie does not ship, and every page shows the copy for its
// own <html lang>. The purpose text and the recorded language follow it.

const TURKISH: VanillaOpenCookieCopy = {
  acceptAll: "Tümünü kabul et",
  close: "Tercihleri kapat",
  description:
    "İzin verdiğiniz isteğe bağlı amaçları seçin. Kararınızı istediğiniz zaman değiştirebilirsiniz.",
  dismiss: "Kapat",
  eyebrow: "Gizlilik tercihleri",
  lang: "tr",
  manage: "Ayarlar",
  notControlled: "Bu seçimlerle kontrol edilmez",
  open: "Gizlilik seçenekleri",
  persistenceFailure:
    "Seçiminiz kaydedilemedi. Ek isteğe bağlı hizmet etkinleştirilmedi; önceden kaydedilen seçimler geçerliliğini korur.",
  rejectAll: "Tümünü reddet",
  requires: "Gerektirir",
  restricted: "Tarayıcınızın gizlilik sinyali tarafından engellendi.",
  retryPersistence: "Yeniden kaydetmeyi dene",
  save: "Seçimleri kaydet",
  title: "Seçimleriniz, açıkça.",
  withdrawConsent: "Onayı geri çek",
};

const COPIES = [VANILLA_COPY_EN, VANILLA_COPY_DE, TURKISH];

const POLICY: PolicyDefinition = {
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
      translations: [
        {
          disclosure: "Misst die Nutzung der Seiten.",
          label: "Statistik",
          locale: "de",
        },
        {
          disclosure: "Sayfa kullanımını ölçer.",
          label: "İstatistik",
          locale: "tr",
        },
      ],
    },
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

function page(lang?: string) {
  const window = new Window({ url: "https://www.example.test/" });
  if (lang !== undefined) {
    window.document.documentElement.setAttribute("lang", lang);
  }
  window.document.body.innerHTML = "<main></main>";
  return { document: window.document as unknown as Document, window };
}

function banner(document: Document) {
  return {
    accept: document.querySelector('[data-oc-action="accept-all"]')
      ?.textContent,
    lang: document.querySelector(".oc-root")?.getAttribute("lang"),
    reject: document.querySelector('[data-oc-action="reject-all"]')
      ?.textContent,
    title: document.querySelector(".oc-bar-title")?.textContent,
  };
}

function purposeLabel(document: Document) {
  document
    .querySelector<HTMLButtonElement>('[data-oc-action="settings"]')
    ?.click();
  return document.querySelector("label.oc-purpose strong")?.textContent;
}

async function shownOn(lang: string | undefined) {
  const { document, window } = page(lang);
  const started = bootstrapOpenCookie({
    copy: COPIES,
    document,
    policyDefinition: POLICY,
  });
  await started.ready;
  const shown = { ...banner(document), purpose: purposeLabel(document) };
  started.destroy();
  window.close();
  return shown;
}

const SHOWN = {
  de: {
    accept: "Alle akzeptieren",
    lang: "de",
    purpose: "Statistik",
    reject: "Alle ablehnen",
    title: VANILLA_COPY_DE.title,
  },
  en: {
    accept: "Accept all",
    lang: "en",
    purpose: "Statistics",
    reject: "Reject all",
    title: VANILLA_COPY_EN.title,
  },
  tr: {
    accept: "Tümünü kabul et",
    lang: "tr",
    purpose: "İstatistik",
    reject: "Tümünü reddet",
    title: "Seçimleriniz, açıkça.",
  },
};

describe("several copies, chosen by the page's language", () => {
  it.each([
    ["tr", SHOWN.tr],
    ["TR", SHOWN.tr],
    ["tr-TR", SHOWN.tr],
    ["de", SHOWN.de],
    ["de-AT", SHOWN.de],
    ["en-GB", SHOWN.en],
  ])("shows a page in %s its own language", async (lang, expected) => {
    expect(await shownOn(lang)).toEqual(expected);
  });

  it.each([["fr"], ["pt-BR"], [""], [undefined]])(
    "shows the first copy on a page in %j, which none matches",
    async (lang) => {
      expect(await shownOn(lang)).toEqual(SHOWN.en);
    },
  );

  it("shows the first copy the site listed, whichever it is", async () => {
    const { document, window } = page("fr");
    const started = bootstrapOpenCookie({
      copy: [TURKISH, VANILLA_COPY_EN],
      document,
      policyDefinition: POLICY,
    });
    await started.ready;

    expect(banner(document).title).toBe(TURKISH.title);
    started.destroy();
    window.close();
  });

  it("records the language of the copy the visitor decided in", async () => {
    const { document, window } = page("tr-TR");
    const started = bootstrapOpenCookie({
      copy: COPIES,
      document,
      policyDefinition: POLICY,
    });
    await started.ready;
    await started.client.acceptAll();

    expect(window.localStorage.getItem("opencookie.consent")).toContain(
      '"locale":"tr"',
    );
    started.destroy();
    window.close();
  });

  it("chooses the same way on the binding's mount", async () => {
    const defined = definePolicy(POLICY);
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
    const binding = createOpenCookieBrowserBinding({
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
    const { document, window } = page("tr");
    const mounted = binding.mount({ copy: COPIES, document });
    await mounted.ready;

    expect(banner(document)).toMatchObject({
      lang: "tr",
      title: TURKISH.title,
    });
    mounted.destroy();
    window.close();
  });

  it("keeps one copy working as before, with English for what it leaves out", async () => {
    const { document, window } = page("tr");
    const started = bootstrapOpenCookie({
      copy: { lang: "tr", title: TURKISH.title },
      document,
      policyDefinition: POLICY,
    });
    await started.ready;

    expect(banner(document)).toEqual({
      accept: "Accept all",
      lang: "tr",
      reject: "Reject all",
      title: TURKISH.title,
    });
    started.destroy();
    window.close();
  });
});

describe("a list of copies the banner cannot use", () => {
  const withoutReject = Object.fromEntries(
    Object.entries(TURKISH).filter(([text]) => text !== "rejectAll"),
  );

  it.each([
    ["an empty list", []],
    ["a copy that leaves a text out", [VANILLA_COPY_EN, withoutReject]],
    ["a copy with a blank text", [{ ...TURKISH, rejectAll: " " }]],
    ["a copy without a language", [{ ...TURKISH, lang: "" }]],
    ["a language that is not a tag", [{ ...TURKISH, lang: "tr_TR" }]],
    ["two copies for one language", [TURKISH, { ...TURKISH, lang: "TR" }]],
  ])("refuses %s before showing anything", (_, copy) => {
    const { document, window } = page("tr");

    expect(() =>
      bootstrapOpenCookie({
        copy: copy as readonly VanillaOpenCookieCopy[],
        document,
        policyDefinition: POLICY,
      }),
    ).toThrow(/^copy/u);
    expect(document.querySelector(".oc-root")).toBeNull();
    window.close();
  });
});
