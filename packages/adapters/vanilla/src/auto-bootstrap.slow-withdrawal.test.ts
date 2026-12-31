import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  type DecisionStore,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import type { GoogleConsentModeCall } from "@opencookie-dev/core/infrastructure";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startAutoBootstrapInTurns } from "./auto-bootstrap.js";
import { bootstrapOpenCookie } from "./index.js";

const { beforeWrite } = vi.hoisted(() => ({
  beforeWrite: vi.fn<() => Promise<void>>(),
}));

// The drop-in uses synchronous Web Storage. Load its real factory from source
// so the test can delay only the compareAndSet promise at the store boundary.
vi.mock("@opencookie-dev/core/auto", () =>
  vi.importActual("../../../core/src/auto.ts"),
);
vi.mock(
  "../../../core/src/infrastructure/storage/local-storage-decision-store.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        Pick<
          typeof import("@opencookie-dev/core"),
          "createLocalStorageDecisionStore"
        >
      >();
    return {
      ...actual,
      createLocalStorageDecisionStore: (
        options: Parameters<typeof createLocalStorageDecisionStore>[0],
      ) => delayWrites(actual.createLocalStorageDecisionStore(options)),
    };
  },
);

function delayWrites(store: DecisionStore): DecisionStore {
  return {
    ...store,
    compareAndSet: async (expected, candidate) => {
      await beforeWrite();
      return store.compareAndSet(expected, candidate);
    },
  };
}

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site" }],
  purposes: ["advertising", "analytics"].map((id) => ({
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
  beforeWrite.mockReset();
});

async function acceptedPage(dropIn = false, receipt?: () => Promise<void>) {
  const window = new Window({ url: "https://shop.example.test/" });
  cleanups.push(() => {
    window.close();
  });
  const document = window.document as unknown as Document;
  const ids = dropIn ? ["analytics"] : ["advertising", "analytics"];
  document.body.innerHTML = ids
    .map(
      (id) =>
        `<iframe data-srcdoc="Vendor frame" data-oc-resource="${id}" data-oc-category="${id}"></iframe>`,
    )
    .join("");
  const script = document.createElement("script");
  script.dataset["ocGoogleConsentMode"] = "basic";
  script.dataset["ocGoogleAnalyticsResource"] = "analytics";
  document.head.append(script);
  const heard: GoogleConsentModeCall[] = [];
  const command = vi.fn((...call: GoogleConsentModeCall): void => {
    heard.push(call);
  });
  Object.assign(window, { gtag: command });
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
  cleanups.push(() => {
    observer.disconnect();
  });
  const started = dropIn
    ? await startAutoBootstrapInTurns(document, script, {
        storage: window.localStorage,
      })
    : bootstrapOpenCookie({
        document,
        googleConsentMode: {
          command,
          purposeMapping: {
            adStoragePurposeIds: ["advertising"],
            analyticsStoragePurposeIds: ["analytics"],
          },
        },
        policyDefinition: POLICY,
        ...(receipt === undefined ? {} : { receipt }),
        store: delayWrites(
          createLocalStorageDecisionStore({
            key: "opencookie.consent",
            schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
            storage: window.localStorage,
          }),
        ),
      });
  cleanups.push(() => {
    started.destroy();
  });
  await started.ready;
  const accepted = started.client.acceptAll();
  if (receipt === undefined) {
    expect(await accepted).toMatchObject({ outcome: "committed" });
  }
  await settle();
  const analyticsStatus = () => heard.at(-1)?.[2].analytics_storage;
  const active = (id: string) =>
    document.querySelector(`iframe[data-oc-active-resource="${id}"]`);
  expect(analyticsStatus()).toBe("granted");
  expect(active("analytics")).not.toBeNull();
  expect(frameStarts.slice().sort()).toEqual(ids);
  return {
    active,
    analyticsStatus,
    client: started.client,
    command,
    document,
    frameStarts,
    heard,
  };
}

type Page = Awaited<ReturnType<typeof acceptedPage>>;

async function holdChoice(page: Page, choose: () => Promise<unknown>) {
  let release: () => void = () => undefined;
  let held = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  beforeWrite.mockImplementationOnce(async () => {
    held = true;
    await gate;
    held = false;
  });
  const choice = choose();
  const finish = async () => {
    release();
    return choice;
  };
  cleanups.push(async () => {
    await finish();
  });
  await settle();
  expect(held, "compareAndSet is still waiting").toBe(true);
  expect(page.client.getSnapshot().runtime.permittedPurposeIds).not.toContain(
    "analytics",
  );
  return finish;
}

describe("a withdrawal through the drop-in while its write is held", () => {
  it("denies analytics in Consent Mode before saving finishes", async () => {
    const page = await acceptedPage(true);
    const before = page.heard.length;
    const finish = await holdChoice(page, () => page.client.withdrawConsent());

    expect(page.analyticsStatus()).toBe("denied");
    expect(await finish()).toMatchObject({ outcome: "committed" });
    expect(page.heard).toHaveLength(before + 1);
  });

  it("takes down the live analytics frame before saving finishes", async () => {
    const page = await acceptedPage(true);
    await holdChoice(page, () => page.client.withdrawConsent());

    expect(page.active("analytics")).toBeNull();
  });
});

describe("a withdrawal through programmatic bootstrap while its write is held", () => {
  it("takes down the frames when the early command throws and retries the denial after saving", async () => {
    const page = await acceptedPage();
    page.command.mockImplementation(() => {
      throw new Error("The early command failed.");
    });
    const finish = await holdChoice(page, () => page.client.withdrawConsent());

    expect(page.active("analytics")).toBeNull();
    expect(page.active("advertising")).toBeNull();
    expect(page.analyticsStatus()).toBe("granted");
    page.command.mockImplementation((...call) => {
      page.heard.push(call);
    });
    expect(await finish()).toMatchObject({ outcome: "committed" });
    expect(page.analyticsStatus()).toBe("denied");
  });

  it("stops analytics before saving finishes when the visitor saves from the open settings", async () => {
    const page = await acceptedPage();
    page.client.openPreferences();
    await settle();
    page.document
      .querySelector<HTMLInputElement>(
        'input[name="opencookie-purpose"][value="analytics"]',
      )
      ?.click();
    const finish = await holdChoice(page, () => {
      page.document
        .querySelector<HTMLButtonElement>('[data-oc-action="save"]')
        ?.click();
      return settle();
    });

    expect(page.analyticsStatus()).toBe("denied");
    expect(page.active("analytics")).toBeNull();
    expect(page.active("advertising")).not.toBeNull();
    await finish();
  });

  it("stops everything at once when the visitor withdraws while the receipt of their acceptance is still being sent", async () => {
    let sent: () => void = () => undefined;
    const receipt = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            sent = resolve;
          }),
      )
      .mockResolvedValue();
    const page = await acceptedPage(false, receipt);
    expect(receipt).toHaveBeenCalledTimes(1);
    const finish = await holdChoice(page, () => page.client.withdrawConsent());

    expect(page.analyticsStatus()).toBe("denied");
    expect(page.active("analytics")).toBeNull();
    expect(page.active("advertising")).toBeNull();
    sent();
    expect(await finish()).toMatchObject({ outcome: "committed" });
    expect(page.analyticsStatus()).toBe("denied");
  });

  it("ends with the visitor's second choice when they accept again during a withdrawal", async () => {
    const page = await acceptedPage();
    const finish = await holdChoice(page, () => page.client.withdrawConsent());
    const whileHeld = page.analyticsStatus();
    const second = page.client.acceptAll();

    await finish();
    expect(await second).toMatchObject({ outcome: "committed" });
    await settle();
    expect(whileHeld).toBe("denied");
    expect(page.analyticsStatus()).toBe("granted");
    expect(page.active("analytics")).not.toBeNull();
  });

  it("keeps the advertising frame running when the visitor turns off only analytics", async () => {
    const page = await acceptedPage();
    const advertising = page.active("advertising");
    const finish = await holdChoice(page, () =>
      page.client.savePreferences(["advertising"]),
    );

    expect(page.active("analytics")).toBeNull();
    expect(page.active("advertising")).toBe(advertising);
    expect(await finish()).toMatchObject({ outcome: "committed" });
    await settle();
    expect(page.active("advertising")).toBe(advertising);
    expect(page.frameStarts.filter((id) => id === "advertising")).toHaveLength(
      1,
    );
  });
});
