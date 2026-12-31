import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  type DecisionStore,
  type OpenCookie,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import type { GoogleConsentModeCall } from "@opencookie-dev/core/infrastructure";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

const PURPOSES = ["advertising", "analytics"];
const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site" }],
  purposes: PURPOSES.map((id) => ({
    dataCategoryIds: ["usage"],
    disclosure: `Uses ${id}.`,
    id,
    operationIds: ["measure"],
    providerIds: ["site"],
    recipientIds: ["site"],
    retentionIds: ["year"],
  })),
  recipients: [{ id: "site" }],
  retentions: [{ id: "year" }],
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

async function openPage(optOut = false) {
  const window = new Window({ url: "https://shop.example.test/" });
  cleanups.push(() => {
    window.close();
  });
  const document = window.document as unknown as Document;
  document.body.innerHTML = PURPOSES.map(
    (id) =>
      `<iframe data-srcdoc="Vendor frame" data-oc-resource="${id}" data-oc-category="${id}"></iframe>`,
  ).join("");
  const reload = vi
    .spyOn(window.location, "reload")
    .mockImplementation(() => undefined);
  const frameStarts: string[] = [];
  const observer = new window.MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const node of addedNodes) {
        if (!(node instanceof window.HTMLIFrameElement)) continue;
        const id = node.dataset["ocActiveResource"];
        if (id !== undefined) frameStarts.push(id);
      }
    }
  });
  observer.observe(window.document.body, { childList: true, subtree: true });

  const calls: GoogleConsentModeCall[] = [];
  const changes: OpenCookieChangeDetail[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    changes.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  });
  const real = createLocalStorageDecisionStore({
    key: "opencookie.consent",
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: window.localStorage,
  });
  const compareAndSet = vi.fn(real.compareAndSet);
  const store: DecisionStore = {
    clear: () => real.clear(),
    clearIfCurrent: (expected) => real.clearIfCurrent(expected),
    compareAndSet,
    read: () => real.read(),
  };
  const started = bootstrapOpenCookie({
    document,
    googleConsentMode: {
      command: (...call) => calls.push(call),
      purposeMapping: {
        adStoragePurposeIds: ["advertising"],
        analyticsStoragePurposeIds: ["analytics"],
      },
    },
    policyDefinition: POLICY,
    ...(optOut
      ? {
          globalPrivacyControl: { purposeIds: ["analytics"] },
          regionProfile: {
            optOutPurposeIds: ["analytics"],
            optOutRegions: ["US"],
            region: "US-CA",
          },
        }
      : {}),
    store,
  });
  cleanups.push(() => {
    observer.disconnect();
    started.destroy();
  });
  await started.ready;
  await settle();

  const client = started.client;
  const activeFrames = () =>
    [...document.querySelectorAll("iframe[data-oc-active-resource]")]
      .map((frame) => frame.getAttribute("data-oc-active-resource"))
      .sort();
  return {
    activeFrames,
    calls,
    changes,
    client,
    frameStarts,
    holdNextWrite: () => {
      let held = false;
      let resume: ((result: "store" | "fail") => void) | undefined;
      const gate = new Promise<"store" | "fail">((resolve) => {
        resume = resolve;
      });
      compareAndSet.mockImplementationOnce(async (expected, candidate) => {
        held = true;
        const result = await gate;
        held = false;
        if (result === "fail") throw new Error("The write failed.");
        return real.compareAndSet(expected, candidate);
      });
      return {
        finish: (result: "store" | "fail") => resume?.(result),
        held: () => held,
      };
    },
    permitted: () => client.getSnapshot().runtime.permittedPurposeIds,
    reload,
  };
}

type Page = Awaited<ReturnType<typeof openPage>>;
type Choose = (client: OpenCookie) => Promise<{ readonly outcome: string }>;

const rejectAll = (client: OpenCookie) => client.rejectAll();
const withdrawConsent = (client: OpenCookie) => client.withdrawConsent();
const saveNarrower = (client: OpenCookie) =>
  client.savePreferences(["advertising"]);
const acceptAll = (client: OpenCookie) => client.acceptAll();

const WAYS: { way: string; choose: Choose; kept: readonly string[] }[] = [
  { way: "rejectAll", choose: rejectAll, kept: [] },
  { way: "withdrawConsent", choose: withdrawConsent, kept: [] },
  {
    way: "savePreferences with fewer purposes",
    choose: saveNarrower,
    kept: ["advertising"],
  },
];

const analyticsStatus = (page: Page) =>
  page.calls.at(-1)?.[2].analytics_storage;
const announced = (page: Page) => page.changes.at(-1)?.permitted;
const grants = ([, , payload]: GoogleConsentModeCall) =>
  Object.values(payload).includes("granted");

async function acceptedPage() {
  const page = await openPage();
  expect(await page.client.acceptAll()).toMatchObject({ outcome: "committed" });
  await settle();
  expect(page.permitted()).toEqual(PURPOSES);
  expect(analyticsStatus(page)).toBe("granted");
  expect(announced(page)).toEqual(PURPOSES);
  expect(page.activeFrames()).toEqual(PURPOSES);
  return page;
}

async function startHeldChoice(
  page: Page,
  choose: Choose,
  kept: readonly string[],
) {
  const write = page.holdNextWrite();
  const choice = choose(page.client);
  const finish = async (result: "store" | "fail") => {
    write.finish(result);
    const outcome = await choice;
    await settle();
    return outcome;
  };
  cleanups.push(async () => {
    await finish("store");
  });
  await settle();
  expect(write.held(), "compareAndSet is still waiting").toBe(true);
  expect(page.permitted()).toEqual(kept);
  expect(
    page.client.getSnapshot().runtime.effectiveAccess.resources,
  ).toContainEqual(
    expect.objectContaining({ access: "blocked", resourceId: "analytics" }),
  );
  return finish;
}

describe("a withdrawal while the store is slow", () => {
  it.each(WAYS)(
    "measures what the page hears for $way",
    async ({ way, choose, kept }) => {
      const page = await acceptedPage();
      const callCount = page.calls.length;
      const changeCount = page.changes.length;
      const finish = await startHeldChoice(page, choose, kept);
      const measure = (fromCall: number, fromChange: number) => ({
        consentMode: page.calls.slice(fromCall),
        activeFrames: page.activeFrames(),
        changeEvents: page.changes.slice(fromChange),
      });
      const before = measure(callCount, changeCount);
      const callsWhileHeld = page.calls.length;
      const changesWhileHeld = page.changes.length;

      expect(await finish("store")).toMatchObject({ outcome: "committed" });
      const after = measure(callsWhileHeld, changesWhileHeld);
      console.info(`${way}: ${JSON.stringify({ before, after })}`);

      expect(before.changeEvents).toEqual([
        {
          permitted: kept,
          restored: false,
          revoked: PURPOSES.filter((id) => !kept.includes(id)),
        },
      ]);
      expect(after.changeEvents).toEqual([]);
      expect(analyticsStatus(page)).toBe("denied");
      expect(page.activeFrames()).toEqual(kept);
      expect(announced(page)).toEqual(kept);
    },
  );

  it.each(WAYS)(
    "tells Consent Mode to stop analytics while $way is still saving",
    async ({ choose, kept }) => {
      const page = await acceptedPage();
      await startHeldChoice(page, choose, kept);

      expect(analyticsStatus(page)).toBe("denied");
    },
  );

  it.each(WAYS)(
    "takes down the analytics frame while $way is still saving",
    async ({ choose, kept }) => {
      const page = await acceptedPage();
      await startHeldChoice(page, choose, kept);

      expect(page.activeFrames()).toEqual(kept);
    },
  );
});

describe("signals that remain safe when a visitor makes a choice", () => {
  it("only sends grants and starts vendors once the acceptance is stored", async () => {
    const page = await openPage();
    const finish = await startHeldChoice(page, acceptAll, []);

    expect(page.calls.some(grants)).toBe(false);
    expect(page.changes.every((event) => event.permitted.length === 0)).toBe(
      true,
    );
    expect(page.frameStarts).toEqual([]);
    expect(page.activeFrames()).toEqual([]);

    expect(await finish("store")).toMatchObject({ outcome: "committed" });
    expect(analyticsStatus(page)).toBe("granted");
    expect(announced(page)).toEqual(PURPOSES);
    expect(page.activeFrames()).toEqual(PURPOSES);
  });

  it("signals a fast withdrawal once to Consent Mode and once to the page", async () => {
    const page = await acceptedPage();
    const callCount = page.calls.length;
    const changeCount = page.changes.length;

    expect(await page.client.withdrawConsent()).toMatchObject({
      outcome: "committed",
    });
    await settle();

    expect(page.calls.slice(callCount)).toEqual([
      [
        "consent",
        "update",
        {
          ad_personalization: "denied",
          ad_storage: "denied",
          ad_user_data: "denied",
          analytics_storage: "denied",
        },
      ],
    ]);
    expect(page.changes.slice(changeCount)).toEqual([
      { permitted: [], restored: false, revoked: PURPOSES },
    ]);
  });

  it.each([
    { choice: "withdrawal", optOut: false, choose: withdrawConsent },
    {
      choice: "objection in an opt-out region",
      optOut: true,
      choose: rejectAll,
    },
  ])(
    "keeps analytics off in this page when storing the $choice fails",
    async ({ optOut, choose }) => {
      const page = optOut ? await openPage(true) : await acceptedPage();
      expect(page.permitted()).toContain("analytics");
      expect(analyticsStatus(page)).toBe("granted");
      expect(announced(page)).toContain("analytics");
      expect(page.activeFrames()).toContain("analytics");
      const callCount = page.calls.length;
      const changeCount = page.changes.length;
      const frameStartCount = page.frameStarts.length;
      const published: (readonly string[])[] = [];
      cleanups.push(
        page.client.subscribe(() => {
          published.push(page.permitted());
        }),
      );

      const finish = await startHeldChoice(page, choose, []);
      expect(await finish("fail")).toMatchObject({ outcome: "degraded" });
      await page.client.refresh();
      await settle();

      expect(page.permitted()).toEqual([]);
      expect(published).not.toEqual([]);
      expect(published.every((ids) => ids.length === 0)).toBe(true);
      expect(page.calls.slice(callCount).some(grants)).toBe(false);
      expect(
        page.changes
          .slice(changeCount)
          .every((event) => event.permitted.length === 0),
      ).toBe(true);
      expect(page.frameStarts.slice(frameStartCount)).toEqual([]);
      expect(analyticsStatus(page)).toBe("denied");
      expect(announced(page)).toEqual([]);
      expect(page.activeFrames()).toEqual([]);
      expect(page.reload).not.toHaveBeenCalled();
    },
  );
});
