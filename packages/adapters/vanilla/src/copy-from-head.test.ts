import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import {
  bootstrapOpenCookieFromHead,
  VANILLA_COPY_DE,
  VANILLA_COPY_EN,
} from "./index.js";

// bootstrapOpenCookieFromHead chooses its copy from a list by the page's
// <html lang> as bootstrapOpenCookie does, shows the policy's text in that
// language, and records that language with the visitor's choice.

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
      ],
    },
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

function page(lang: string) {
  const window = new Window({ url: "https://www.example.test/" });
  window.document.documentElement.setAttribute("lang", lang);
  window.document.body.innerHTML = "<main></main>";
  return { document: window.document as unknown as Document, window };
}

function shown(document: Document) {
  const banner = {
    accept: document.querySelector('[data-oc-action="accept-all"]')
      ?.textContent,
    lang: document.querySelector(".oc-root")?.getAttribute("lang"),
    reject: document.querySelector('[data-oc-action="reject-all"]')
      ?.textContent,
    title: document.querySelector(".oc-bar-title")?.textContent,
  };
  document
    .querySelector<HTMLButtonElement>('[data-oc-action="settings"]')
    ?.click();
  return {
    ...banner,
    purpose: document.querySelector("label.oc-purpose strong")?.textContent,
  };
}

describe("a list of copies through bootstrapOpenCookieFromHead", () => {
  it("shows a de-AT page the German copy and records de", async () => {
    const { document, window } = page("de-AT");
    const started = await bootstrapOpenCookieFromHead({
      copy: [VANILLA_COPY_EN, VANILLA_COPY_DE],
      document,
      policyDefinition: POLICY,
    });
    await started.ready;

    expect(shown(document)).toEqual({
      accept: VANILLA_COPY_DE.acceptAll,
      lang: "de",
      purpose: "Statistik",
      reject: VANILLA_COPY_DE.rejectAll,
      title: VANILLA_COPY_DE.title,
    });
    await started.client.acceptAll();
    expect(window.localStorage.getItem("opencookie.consent")).toContain(
      '"locale":"de"',
    );
    started.destroy();
    window.close();
  });

  it("shows a page no copy matches the first copy and records its language", async () => {
    const { document, window } = page("fr");
    const started = await bootstrapOpenCookieFromHead({
      copy: [VANILLA_COPY_EN, VANILLA_COPY_DE],
      document,
      policyDefinition: POLICY,
    });
    await started.ready;

    expect(shown(document)).toEqual({
      accept: VANILLA_COPY_EN.acceptAll,
      lang: "en",
      purpose: "Statistics",
      reject: VANILLA_COPY_EN.rejectAll,
      title: VANILLA_COPY_EN.title,
    });
    await started.client.acceptAll();
    expect(window.localStorage.getItem("opencookie.consent")).toContain(
      '"locale":"en"',
    );
    started.destroy();
    window.close();
  });
});
