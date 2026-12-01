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
  lang: "fr",
  manage: "Paramètres",
  notControlled: "Non contrôlé par ces choix",
  open: "Choix de confidentialité",
  persistenceFailure:
    "Votre choix n'a pas pu être enregistré. Aucun autre service facultatif n'a été activé, et les choix enregistrés auparavant restent valables.",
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

// Every page passes the same list and shows the copy for its <html lang>:
// a page in fr-CA shows French, and a page in es, with no copy, English.
export function startOpenCookie(document: Document): BootstrappedOpenCookie {
  return bootstrapOpenCookie({ copy: copies, document, policyDefinition });
}

// OpenCookie reads the page's language when it starts. A language switch
// without a page load starts it again, after <html lang> changes.
export function switchLanguage(
  document: Document,
  running: BootstrappedOpenCookie,
  lang: string,
): BootstrappedOpenCookie {
  running.destroy();
  document.documentElement.lang = lang;
  return startOpenCookie(document);
}
// docs:display:end

async function expectShown(
  running: BootstrappedOpenCookie,
  document: Document,
  expected: { readonly purpose: string; readonly title: string },
): Promise<void> {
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
      `A page in ${document.documentElement.lang} showed ${String(title)} and ${String(purpose)}.`,
    );
  }
}

export async function run(): Promise<void> {
  const window = new Window({ url: "https://www.example.test/" });
  const document = window.document as unknown as Document;
  document.documentElement.lang = "fr-CA";

  let running = startOpenCookie(document);
  await expectShown(running, document, {
    purpose: "Statistiques",
    title: french.title,
  });

  running = switchLanguage(document, running, "es");
  await expectShown(running, document, {
    purpose: "Statistics",
    title: VANILLA_COPY_EN.title,
  });

  running = switchLanguage(document, running, "de-AT");
  await expectShown(running, document, {
    purpose: "Statistik",
    title: VANILLA_COPY_DE.title,
  });
  await running.client.acceptAll();
  if (
    !window.localStorage
      .getItem("opencookie.consent")
      ?.includes('"locale":"de"')
  ) {
    throw new Error("The decision did not record the language it was made in.");
  }
  running.destroy();
  window.close();
}
