import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  type DecisionStore,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, expect, it } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// Under a region's opt-out default, a Save that equals what already runs is no
// choice. While another choice is still being saved, it is one: the visitor's
// last Save counts.

const purpose = (id: string): PolicyDefinition["purposes"][number] => ({
  dataCategoryIds: ["usage"],
  disclosure: `Uses ${id}.`,
  id,
  operationIds: ["measure"],
  providerIds: ["site"],
  recipientIds: ["site"],
  retentionIds: ["year"],
});
const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site" }],
  purposes: [purpose("advertising"), purpose("analytics")],
  recipients: [{ id: "site" }],
  retentions: [{ id: "year" }],
};

const settle = async () => {
  for (let turn = 0; turn < 4; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A first visit from a listed region. Every save waits for `release`. */
async function firstVisit(optOutPurposeIds: readonly string[]) {
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  const held: (() => void)[] = [];
  const changes: OpenCookieChangeDetail[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    changes.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  });
  let slow = true;
  const real = createLocalStorageDecisionStore({
    key: "opencookie.consent",
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: window.localStorage,
  });
  const store: DecisionStore = {
    clear: () => real.clear(),
    clearIfCurrent: (expected) => real.clearIfCurrent(expected),
    compareAndSet: async (expected, candidate) => {
      if (slow) await new Promise<void>((resolve) => held.push(resolve));
      return real.compareAndSet(expected, candidate);
    },
    read: () => real.read(),
  };
  const started = bootstrapOpenCookie({
    document,
    globalPrivacyControl: { purposeIds: optOutPurposeIds },
    policyDefinition: POLICY,
    regionProfile: { optOutPurposeIds, optOutRegions: ["US"], region: "US-CA" },
    store,
  });
  cleanups.push(() => {
    started.destroy();
    window.close();
  });
  await started.ready;
  await settle();
  const permitted = () =>
    started.client.getSnapshot().runtime.permittedPurposeIds;
  expect(permitted()).toEqual(optOutPurposeIds);
  const click = (action: string) => {
    const target = document.querySelector<HTMLElement>(
      `[data-oc-action="${action}"]`,
    );
    if (target === null) throw new Error(`There is no ${action} button.`);
    target.click();
  };
  return {
    changes,
    /** Opens the settings, turns the named switches, and saves. */
    choose: async (switches: Readonly<Record<string, boolean>>) => {
      click("open");
      await settle();
      const shown: Record<string, boolean> = {};
      for (const input of document.querySelectorAll<HTMLInputElement>(
        'input[name="opencookie-purpose"]',
      )) {
        shown[input.value] = input.checked;
        const wanted = switches[input.value];
        if (wanted !== undefined && wanted !== input.checked) input.click();
      }
      click("save");
      await settle();
      return shown;
    },
    permitted,
    release: async () => {
      slow = false;
      for (const resume of held.splice(0)) resume();
      await settle();
    },
  };
}

it("keeps running what the visitor left on, and lets a later Save turn that off too", async () => {
  const visit = await firstVisit(["advertising", "analytics"]);
  await visit.choose({ advertising: false });
  expect(visit.permitted()).toEqual(["analytics"]);

  const shown = await visit.choose({ analytics: false });
  expect(shown).toEqual({ advertising: false, analytics: true });
  expect(visit.permitted()).toEqual([]);

  await visit.release();
  expect(visit.permitted()).toEqual([]);
});

it("counts a Save that goes back to the default while a wider choice is being saved", async () => {
  const visit = await firstVisit(["analytics"]);
  await visit.choose({ advertising: true });
  expect(visit.permitted()).toEqual(["analytics"]);

  await visit.choose({ advertising: false });

  await visit.release();
  expect(visit.permitted()).toEqual(["analytics"]);
});

it("announces what a choice turns off before it is stored, and what it adds only after", async () => {
  const visit = await firstVisit(["analytics"]);
  visit.changes.length = 0;

  await visit.choose({ advertising: true, analytics: false });
  expect(visit.changes).toEqual([
    { permitted: [], restored: false, revoked: ["analytics"] },
  ]);

  await visit.release();
  expect(visit.changes.slice(1)).toEqual([
    { permitted: ["advertising"], restored: false, revoked: [] },
  ]);
});
