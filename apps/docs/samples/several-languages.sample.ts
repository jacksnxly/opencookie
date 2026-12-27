import { Window } from "happy-dom";

// docs:consumer-path: src/several-languages.ts
// docs:display:start
import type { PolicyDefinition } from "@opencookie-dev/core";
import {
  bootstrapOpenCookie,
  VANILLA_COPY_DE,
  VANILLA_COPY_EN,
  type BootstrappedOpenCookie,
  type VanillaOpenCookieCopy,
} from "@opencookie-dev/vanilla";

// OpenCookie ships English and German. The site writes the copy for every
// other language it shows, with every text of the banner.
const french: VanillaOpenCookieCopy = {
  acceptAll: "Tout accepter",
  close: "Fermer les préférences",
  description:
    "Choisissez les finalités facultatives que vous autorisez. Vous pouvez modifier votre décision à tout moment.",
  dismiss: "Fermer",
  eyebrow: "Préférences de confidentialité",
  keptOff:
    "Enregistré. Cette page n'a pas pu vérifier votre choix précédent. Désactivé pour l'instant\u00a0:",
  lang: "fr",
  manage: "Paramètres",
  notControlled: "Non contrôlé par ces choix",
  open: "Choix de confidentialité",
  persistenceFailure:
    "Votre choix n'a pas pu être enregistré. Aucun autre service facultatif n'a été activé. Nous pourrons vous redemander votre choix lors de votre prochaine visite.",
  rejectAll: "Tout refuser",
  requires: "Nécessite",
  restricted: "Bloqué par le signal de confidentialité de votre navigateur.",
  retryPersistence: "Réessayer d'enregistrer",
  save: "Enregistrer les choix",
  title: "Vos choix, en toute clarté.",
  withdrawConsent: "Retirer le consentement",
};

// The default language first: a page whose language has no copy shows it.
const copies = [VANILLA_COPY_EN, VANILLA_COPY_DE, french];

// One policy, with each purpose's text in every language the site shows.
export const policyDefinition: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "aggregate-measurement" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    {
      dataCategoryIds: ["usage-event"],
      disclosure: "Measures page use in aggregate.",
      id: "analytics",
      label: "Statistics",
      operationIds: ["aggregate-measurement"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["thirteen-months"],
      translations: [
        {
          disclosure: "Misst die Nutzung der Seiten in zusammengefasster Form.",
          label: "Statistik",
          locale: "de",
        },
        {
          disclosure: "Mesure l'utilisation des pages de façon agrégée.",
          label: "Statistiques",
          locale: "fr",
        },
      ],
    },
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

// Every page passes the same list and shows the copy for its <html lang>,
// which OpenCookie reads once, when it starts: a page in fr-CA shows French,
// one in de-AT German, and one in es, which has no copy, English.
export function startOpenCookie(document: Document): BootstrappedOpenCookie {
  return bootstrapOpenCookie({ copy: copies, document, policyDefinition });
}
// docs:display:end

interface ShownPage {
  readonly locale?: string;
  readonly purpose: string;
  readonly title: string;
}

// One window for each page, as each page load starts OpenCookie anew.
async function expectPage(lang: string, expected: ShownPage): Promise<void> {
  const window = new Window({ url: "https://www.example.test/" });
  const document = window.document as unknown as Document;
  document.documentElement.lang = lang;
  const running = startOpenCookie(document);
  try {
    await running.ready;
    const title = document.querySelector(".oc-bar-title")?.textContent;
    document
      .querySelector<HTMLButtonElement>('[data-oc-action="settings"]')
      ?.click();
    const purpose = document.querySelector(
      "label.oc-purpose strong",
    )?.textContent;
    if (title !== expected.title || purpose !== expected.purpose) {
      throw new Error(
        `A page in ${lang} showed ${String(title)} and ${String(purpose)}.`,
      );
    }
    if (expected.locale !== undefined) {
      await running.client.acceptAll();
      const stored = window.localStorage.getItem("opencookie.consent");
      if (stored?.includes(`"locale":"${expected.locale}"`) !== true) {
        throw new Error(
          `A decision on a page in ${lang} did not record ${expected.locale}.`,
        );
      }
    }
  } finally {
    running.destroy();
    window.close();
  }
}

export async function run(): Promise<void> {
  await expectPage("fr-CA", { purpose: "Statistiques", title: french.title });
  await expectPage("es", {
    purpose: "Statistics",
    title: VANILLA_COPY_EN.title,
  });
  await expectPage("de-AT", {
    locale: "de",
    purpose: "Statistik",
    title: VANILLA_COPY_DE.title,
  });
}
