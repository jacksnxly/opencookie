import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";

import { startAutoBootstrap } from "./auto-bootstrap.js";
import { bootstrapOpenCookie } from "./index.js";

// The stored decision survives the cleanup paths the other decision-key-guard
// files leave out: the cleanup that runs when one purpose of a container
// serving several is turned off, the drop-in's cleanups when its
// data-oc-storage-key matches what an element declares, and an iframe
// placeholder's cleanup. The helpers are copied from
// decision-key-guard.test.ts, the policy from any-of-withdrawal.test.ts and
// the drop-in harness from bootstrap.test.ts.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const SITE = "https://www.example.test/";

function page(markup = "<main></main>") {
  const window = new Window({ url: SITE });
  window.document.body.innerHTML = markup;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document: window.document as unknown as Document, window };
}

function idGenerator(): (kind: "record" | "transition") => string {
  let sequence = 0;
  return (kind) => `${kind}-${String(++sequence)}`;
}

const TWO_PURPOSES: PolicyDefinition = {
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

/** An analytics script, the drop-in's purpose, declaring `stores`. */
const tracker = (stores: string) =>
  [
    '<script type="text/plain" data-src="https://tracker.example.test/t.js"',
    ` data-oc-resource="tracker" data-oc-category="analytics" data-oc-stores="${stores}"></script>`,
  ].join("");

/** A drop-in script tag in the page's head, with its data- attributes. */
function dropIn(
  document: Document,
  dataset: Readonly<Record<string, string>>,
): HTMLScriptElement {
  const script = document.createElement("script");
  for (const [name, value] of Object.entries(dataset)) {
    script.dataset[name] = value;
  }
  document.head.append(script);
  return script;
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("a purpose turned off keeps the bootstrap's storageKey, though its scoped store matches it", async () => {
  // A started container serving both purposes, whose advertising store also
  // matches the key the decision is stored under.
  const { document, window } = page(
    [
      '<script type="text/plain" data-src="https://tags.example.test/container.js"',
      ' data-oc-resource="container" data-oc-category="analytics advertising"',
      ' data-oc-match="any" data-oc-stores="advertising=local:site*"></script>',
    ].join(""),
  );
  const start = () =>
    bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      storageKey: "site.consent",
    });
  const first = start();
  await first.ready;
  await first.client.savePreferences(["advertising", "analytics"]);
  await settle();

  // Turning advertising off deletes what the container declares for it,
  // while analytics keeps the container allowed.
  await first.client.savePreferences(["analytics"]);
  await settle();

  await expect(
    createLocalStorageDecisionStore({
      key: "site.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: (window as unknown as { localStorage: Storage }).localStorage,
    }).read(),
  ).resolves.toMatchObject({
    state: {
      record: { decisions: { advertising: "denied", analytics: "granted" } },
    },
    status: "stored",
  });
  first.destroy();
  await settle();

  // A later load on the same window restores that choice.
  const second = start();
  try {
    await second.ready;
    await settle();

    expect(second.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    expect(document.querySelector(".oc-bar")).toBeNull();
  } finally {
    second.destroy();
    window.close();
  }
});

it("the drop-in's data-oc-storage-key in Web Storage survives a declaration that matches it", async () => {
  const { document, window } = page(tracker("local:site*"));
  const storage = window.localStorage;

  // Load 1: the visitor rejects all, and the page ends by destroying the
  // drop-in, which cleans up what every blocked resource declares.
  const first = startAutoBootstrap(
    document,
    dropIn(document, { ocStorageKey: "site.consent" }),
    { idGenerator: idGenerator(), now: () => 1_700_000_000_000, storage },
  );
  await first.ready;
  await first.client.rejectAll();
  await settle();
  expect(storage.getItem("site.consent")).not.toBeNull();
  first.destroy();
  await settle();

  // Load 2: a second drop-in on the same window and storage.
  const second = startAutoBootstrap(
    document,
    dropIn(document, { ocStorageKey: "site.consent" }),
    { idGenerator: idGenerator(), now: () => 1_700_000_000_001, storage },
  );
  try {
    await second.ready;
    await settle();

    expect(second.client.getSnapshot()).toMatchObject({
      record: { method: "reject-all" },
    });
    expect(document.querySelector(".oc-bar")).toBeNull();
  } finally {
    second.destroy();
    window.close();
  }
});

it("the drop-in's data-oc-storage-key as a cookie survives a declaration that matches it", async () => {
  // The document's own cookies, so the cleanup can reach the decision.
  const { document, window } = page(tracker("cookie:site_*"));
  const cookieDropIn = { ocStorage: "cookie", ocStorageKey: "site_consent" };

  // Load 1: the visitor rejects all, and the page ends by destroying the
  // drop-in, which cleans up what every blocked resource declares.
  const first = startAutoBootstrap(document, dropIn(document, cookieDropIn), {
    idGenerator: idGenerator(),
    now: () => 1_700_000_000_000,
  });
  await first.ready;
  await first.client.rejectAll();
  await settle();
  expect(document.cookie).toContain("site_consent=");
  first.destroy();
  await settle();

  // Load 2: a second drop-in on the same window and cookies.
  const second = startAutoBootstrap(document, dropIn(document, cookieDropIn), {
    idGenerator: idGenerator(),
    now: () => 1_700_000_000_001,
  });
  try {
    await second.ready;
    await settle();

    expect(second.client.getSnapshot()).toMatchObject({
      record: { method: "reject-all" },
    });
    expect(document.querySelector(".oc-bar")).toBeNull();
  } finally {
    second.destroy();
    window.close();
  }
});

it("an iframe placeholder's declaration that matches the bootstrap's storageKey never deletes the decision", async () => {
  // A blocked video whose placeholder declares every key starting with
  // "site", which the decision's storageKey does too.
  const { document, window } = page(
    [
      '<template data-oc-iframe data-src="https://video.example.test/embed"',
      ' data-oc-resource="video" data-oc-category="analytics"',
      ' data-oc-stores="local:site*"></template>',
    ].join(""),
  );
  const start = () =>
    bootstrapOpenCookie({ document, storageKey: "site.consent" });

  // Load 1: the visitor rejects all, and the page ends by destroying
  // OpenCookie, which cleans up what every blocked resource declares.
  const first = start();
  await first.ready;
  await first.client.rejectAll();
  await settle();
  expect(window.localStorage.getItem("site.consent")).not.toBeNull();
  first.destroy();
  await settle();

  // Load 2: a new bootstrap on the same window restores the refusal.
  const second = start();
  try {
    await second.ready;
    await settle();

    expect(second.client.getSnapshot()).toMatchObject({
      record: { method: "reject-all" },
    });
    expect(document.querySelector(".oc-bar")).toBeNull();
  } finally {
    second.destroy();
    window.close();
  }
});
