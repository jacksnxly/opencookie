import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  VANILLA_COPY_DE,
  VANILLA_COPY_DE_DU,
  VANILLA_COPY_EN,
} from "./index.js";

// The notice after a failed save says only what holds after each of them. Most
// failed saves also remove the choice stored earlier, so that no wider consent
// comes back on the next page. The notice must not say that it still applies.

const DECISION_KEY = "opencookie.consent";
const BOTH = ["advertising", "analytics"];
const ONE = ["analytics"];
const NONE: readonly string[] = [];

const TWO_PURPOSES: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: BOTH.map((id) => ({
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

const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

afterEach(() => {
  vi.restoreAllMocks();
});

type Client = ReturnType<typeof bootstrapOpenCookie>["client"];

/** A page over the given stored choice; `full` makes every write fail. */
async function page(stored: string | null, fullAtLoad = false) {
  const window = new Window({ url: "https://shop.example.test/" });
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const document = window.document as unknown as Document;
  const { localStorage } = window as unknown as { localStorage: Storage };
  if (stored !== null) localStorage.setItem(DECISION_KEY, stored);
  let full = fullAtLoad;
  const started = bootstrapOpenCookie({
    document,
    policyDefinition: TWO_PURPOSES,
    storage: {
      getItem: (key) => localStorage.getItem(key),
      removeItem: (key) => {
        localStorage.removeItem(key);
      },
      setItem: (key, value) => {
        if (full) {
          throw new DOMException("The quota is used up.", "QuotaExceededError");
        }
        localStorage.setItem(key, value);
      },
    },
  });
  await started.ready;
  await settle();
  return {
    client: started.client,
    close: () => {
      started.destroy();
      window.close();
    },
    fill: () => {
      full = true;
    },
    notice: () => document.querySelector('[role="alert"]')?.textContent,
    permitted: () => started.client.getSnapshot().runtime.permittedPurposeIds,
    stored: () => localStorage.getItem(DECISION_KEY),
  };
}

/** The choice an earlier visit stored. */
async function earlierChoice(granted: readonly string[]) {
  const earlier = await page(null);
  await earlier.client.savePreferences(granted);
  await settle();
  const stored = earlier.stored();
  earlier.close();
  if (stored === null) throw new Error("The earlier visit must be stored.");
  return stored;
}

const accept = (client: Client) => client.acceptAll();
const narrow = (client: Client) => client.savePreferences(ONE);
const reject = (client: Client) => client.rejectAll();

describe("the notice after a failed save", () => {
  it.each([
    ["a first acceptance", undefined, false, accept, NONE, false],
    ["a first refusal", undefined, false, reject, NONE, false],
    ["a wider choice", ONE, false, accept, ONE, true],
    ["a narrower choice", BOTH, false, narrow, ONE, false],
    ["a refusal", BOTH, false, reject, NONE, false],
    [
      "a choice on a page that could not restore",
      BOTH,
      true,
      narrow,
      NONE,
      false,
    ],
  ] as const)(
    "holds after %s",
    async (_name, earlier, fullAtLoad, choose, permitted, keepsEarlier) => {
      const stored =
        earlier === undefined ? null : await earlierChoice(earlier);
      const tab = await page(stored, fullAtLoad);
      try {
        tab.fill();
        await choose(tab.client);
        await settle();

        expect(tab.permitted()).toEqual(permitted);
        expect(tab.stored() !== null).toBe(keepsEarlier);
        expect(tab.notice()).toBe(
          "We could not save your choice. No additional optional services were enabled here. The next page may not know your choice.",
        );
      } finally {
        tab.close();
      }
    },
  );

  it("allows for a choice that survives a reported failure in German", () => {
    expect(VANILLA_COPY_DE.persistenceFailure).toContain(
      "Die nächste Seite kennt Ihre Auswahl möglicherweise nicht.",
    );
    expect(VANILLA_COPY_DE_DU.persistenceFailure).toContain(
      "Die nächste Seite kennt deine Auswahl möglicherweise nicht.",
    );
  });

  it("does not say in any language that an earlier choice still applies", () => {
    expect(VANILLA_COPY_EN.persistenceFailure).not.toMatch(/remain|effect/u);
    for (const copy of [VANILLA_COPY_DE, VANILLA_COPY_DE_DU]) {
      expect(copy.persistenceFailure).not.toMatch(/gelten|gilt|weiterhin/u);
    }
  });
});
