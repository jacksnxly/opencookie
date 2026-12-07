import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type OpenCookie,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createOpenCookieBrowserBinding } from "./index.js";

// A binding whose client reads its decision while no mount exists (a mount
// destroyed in the same turn, the next one a turn later) must restore the
// stored decision on that next mount instead of asking again, and must delete
// nothing meanwhile.

const KEY = "opencookie.remount.test";
const NOW = 1_700_000_000_000;

const settleDom = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};
// A turn later: settled, and at least one more macrotask.
const aTurnLater = async (): Promise<void> => {
  await settleDom();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function declaration(document: Document): HTMLScriptElement {
  const script = document.createElement("script");
  script.type = "text/plain";
  script.dataset["ocCategory"] = "analytics";
  script.dataset["ocResource"] = "analytics-script";
  script.dataset["ocStores"] = "local:an_*";
  script.textContent = "globalThis.__openCookieRemountTest = true";
  return script;
}

function page() {
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  document.body.append(declaration(document));
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document, window };
}

function policyParts(policyVersion = "policy-1") {
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Understand aggregate site usage.",
        id: "analytics",
        label: "Analytics",
        operationIds: ["aggregate-measurement"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["session"],
      },
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: [
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "measurement-service",
      },
    ],
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) throw new Error("Test resource policy invalid.");
  return {
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion,
    }),
    resourcePolicy: resourcePolicy.resourcePolicy,
  };
}

function createBinding(
  onError?: (error: unknown) => void,
  adoptStoredDecision?: OpenCookie["adoptStoredDecision"],
  snapshotFails?: () => boolean,
  policyVersion = "policy-1",
  broadcast?: () => Promise<void>,
) {
  const parts = policyParts(policyVersion);
  let client: OpenCookie | undefined;
  const binding = createOpenCookieBrowserBinding({
    createClient: (ports) => {
      client = createOpenCookie({
        ...(broadcast === undefined ? {} : { broadcast }),
        consentDurationMs: 86_400_000,
        idGenerator: ports.idGenerator,
        now: ports.now,
        policySnapshot: parts.policySnapshot,
        reconcile: ports.reconcile,
        resourcePolicy: parts.resourcePolicy,
        store: createLocalStorageDecisionStore({
          key: KEY,
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: ports.storage,
        }),
      });
      // The binding calls the client's methods unbound, so a copy with one
      // method replaced behaves as the client otherwise.
      const shared: OpenCookie =
        adoptStoredDecision === undefined
          ? client
          : Object.freeze({ ...client, adoptStoredDecision });
      if (snapshotFails === undefined) return shared;
      const read = shared.getSnapshot;
      return Object.freeze({
        ...shared,
        getSnapshot: () => {
          if (snapshotFails()) throw new Error("The snapshot cannot be read.");
          return read();
        },
      });
    },
    now: () => NOW,
  });
  if (client === undefined) throw new Error("Client factory was not invoked.");
  const mountOptions = (document: Document) => ({
    document,
    ...(onError === undefined ? {} : { onError }),
  });
  return { binding, client, mountOptions };
}

/** A first binding on the document stores a decision, then is destroyed. */
async function storeDecision(
  document: Document,
  method: "acceptAll" | "rejectAll",
  policyVersion?: string,
): Promise<void> {
  const first = createBinding(undefined, undefined, undefined, policyVersion);
  const mounted = first.binding.mount(first.mountOptions(document));
  await mounted.ready;
  await first.client[method]();
  expect(first.client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
  mounted.destroy();
  await aTurnLater();
}

/** Mount, destroy in the same turn, settle, then mount again a turn later. */
async function earlyDestroyThenRemount(
  fixture: ReturnType<typeof createBinding>,
  document: Document,
) {
  const early = fixture.binding.mount(fixture.mountOptions(document));
  early.destroy();
  void early.ready.catch(() => undefined);
  await aTurnLater();
  const again = fixture.binding.mount(fixture.mountOptions(document));
  return { again, early };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a binding destroyed before its first read and mounted again a turn later", () => {
  it("restores a stored refusal when the binding is destroyed before its first read and mounted again a turn later", async () => {
    const { document, window } = page();
    await storeDecision(document, "rejectAll");

    const fixture = createBinding();
    const { again } = await earlyDestroyThenRemount(fixture, document);
    await again.ready;
    await settleDom();

    expect(document.querySelector(".oc-bar")).toBeNull();
    const snapshot = fixture.client.getSnapshot();
    expect(snapshot.record?.method).toBe("reject-all");
    expect(snapshot.readiness).toBe("ready");
    again.destroy();
    window.close();
  });

  it("starts a stored grant's resource once and keeps its storage when the binding is destroyed before its first read and mounted again a turn later", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll");
    window.localStorage.setItem("an_1", "vendor-id");

    const fixture = createBinding();
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");

    const again = fixture.binding.mount(fixture.mountOptions(document));
    await again.ready;
    await settleDom();

    expect(document.querySelector(".oc-bar")).toBeNull();
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(1);
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    again.destroy();
    window.close();
  });

  it("saves a new choice after that remount", async () => {
    const { document, window } = page();
    await storeDecision(document, "rejectAll");

    const fixture = createBinding();
    const { again } = await earlyDestroyThenRemount(fixture, document);
    await again.ready;
    await settleDom();
    await fixture.client.acceptAll();
    await settleDom();

    const snapshot = fixture.client.getSnapshot();
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.record?.method).toBe("accept-all");
    expect(JSON.stringify(window.localStorage.getItem(KEY))).toContain(
      "accept-all",
    );
    again.destroy();
    window.close();
  });

  it("reports no error when the binding is destroyed before its first read and mounted again", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll");

    const onError = vi.fn();
    const fixture = createBinding(onError);
    const { again, early } = await earlyDestroyThenRemount(fixture, document);
    await expect(early.ready).resolves.toBeUndefined();
    await expect(again.ready).resolves.toBeUndefined();
    await settleDom();

    expect(onError).not.toHaveBeenCalled();
    again.destroy();
    window.close();
  });

  it("still asks on a first visit after an early destroy and a later remount", async () => {
    const { document, window } = page();

    const fixture = createBinding();
    const { again } = await earlyDestroyThenRemount(fixture, document);
    await again.ready;
    await settleDom();

    expect(document.querySelector(".oc-bar")).not.toBeNull();
    expect(fixture.client.getSnapshot().record).toBeUndefined();
    again.destroy();
    window.close();
  });

  it("writes nothing while the binding is unmounted after an early destroy", async () => {
    const { document, window } = page();
    await storeDecision(document, "rejectAll");
    const stored = window.localStorage.getItem(KEY);
    expect(stored).not.toBeNull();
    const setItem = vi.spyOn(window.localStorage, "setItem");
    const removeItem = vi.spyOn(window.localStorage, "removeItem");

    const fixture = createBinding();
    expect(window.localStorage.getItem(KEY)).toBe(stored);
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();
    expect(window.localStorage.getItem(KEY)).toBe(stored);

    const again = fixture.binding.mount(fixture.mountOptions(document));
    expect(window.localStorage.getItem(KEY)).toBe(stored);
    await again.ready;
    await settleDom();
    expect(window.localStorage.getItem(KEY)).toBe(stored);
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    again.destroy();
    window.close();
  });

  it("never shows the first-visit bar while it restores a stored refusal after an early destroy and a later remount", async () => {
    const { document, window } = page();
    await storeDecision(document, "rejectAll");

    const fixture = createBinding();
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();

    const insertedBars: Element[] = [];
    const observer = new window.MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          const element = node as unknown as Element;
          if (element.nodeType !== 1) continue;
          if (
            element.matches(".oc-bar") ||
            element.querySelector(".oc-bar") !== null
          ) {
            insertedBars.push(element);
          }
        }
      }
    });
    observer.observe(window.document, { childList: true, subtree: true });

    const again = fixture.binding.mount(fixture.mountOptions(document));
    await again.ready;
    await aTurnLater();
    // Records are delivered as microtasks; take any still queued.
    for (const record of observer.takeRecords()) {
      for (const node of Array.from(record.addedNodes)) {
        const element = node as unknown as Element;
        if (
          element.nodeType === 1 &&
          (element.matches(".oc-bar") || element.querySelector(".oc-bar"))
        ) {
          insertedBars.push(element);
        }
      }
    }
    observer.disconnect();

    expect(insertedBars).toHaveLength(0);
    expect(fixture.client.getSnapshot().record?.method).toBe("reject-all");
    again.destroy();
    window.close();
  });

  it("presents as before and reports nothing when the adoption after an early destroy fails", async () => {
    const { document, window } = page();
    await storeDecision(document, "rejectAll");

    const onError = vi.fn();
    const fixture = createBinding(onError);
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();

    const getItem = window.localStorage.getItem.bind(window.localStorage);
    vi.spyOn(window.localStorage, "getItem").mockImplementation((key) => {
      if (key === KEY) throw new Error("The decision store is offline.");
      return getItem(key);
    });
    const again = fixture.binding.mount(fixture.mountOptions(document));
    await expect(again.ready).resolves.toBeUndefined();
    await aTurnLater();

    expect(onError).not.toHaveBeenCalled();
    // As without the adoption: no decision could be read, so the first-visit
    // bar shows and nothing optional runs.
    expect(document.querySelector(".oc-bar")).not.toBeNull();
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(0);
    again.destroy();
    window.close();
  });

  it("starts nothing when the adoption of a stored grant after an early destroy fails", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll");

    const onError = vi.fn();
    const fixture = createBinding(onError);
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();

    const getItem = window.localStorage.getItem.bind(window.localStorage);
    vi.spyOn(window.localStorage, "getItem").mockImplementation((key) => {
      if (key === KEY) throw new Error("The decision store is offline.");
      return getItem(key);
    });
    const again = fixture.binding.mount(fixture.mountOptions(document));
    await expect(again.ready).resolves.toBeUndefined();
    await aTurnLater();

    // The stored grant was never read back, so it does not count.
    expect(fixture.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(0);
    expect(document.querySelector(".oc-bar")).not.toBeNull();
    expect(onError).not.toHaveBeenCalled();
    again.destroy();
    window.close();
  });

  it("presents as before and reports nothing when the adoption after an early destroy rejects", async () => {
    const { document, window } = page();
    await storeDecision(document, "rejectAll");

    const onError = vi.fn();
    const adoption = vi.fn(() =>
      Promise.reject(new Error("The adoption failed.")),
    );
    const fixture = createBinding(onError, adoption);
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();

    const again = fixture.binding.mount(fixture.mountOptions(document));
    await expect(again.ready).resolves.toBeUndefined();
    await aTurnLater();

    expect(adoption).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(document.querySelector(".oc-bar")).not.toBeNull();
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(0);
    again.destroy();
    window.close();
  });

  it("deletes what a refusal confirmed after an early destroy and a remount does not allow when that mount is destroyed", async () => {
    const { document, window } = page();

    const fixture = createBinding();
    const { again } = await earlyDestroyThenRemount(fixture, document);
    await again.ready;
    await settleDom();
    await fixture.client.rejectAll();
    await settleDom();
    expect(fixture.client.getSnapshot().lastPersistenceStatus).toBe(
      "confirmed",
    );

    window.localStorage.setItem("an_3", "x");
    again.destroy();
    await aTurnLater();

    expect(window.localStorage.getItem("an_3")).toBeNull();
    expect(window.localStorage.getItem(KEY)).not.toBeNull();
    window.close();
  });

  it("deletes nothing when the snapshot cannot be read at a destroy after a read made while no mount existed", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll");
    window.localStorage.setItem("an_1", "vendor-id");

    let broken = false;
    const fixture = createBinding(
      () => undefined,
      undefined,
      () => broken,
    );
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    broken = true;
    void early.ready.catch(() => undefined);
    await aTurnLater();

    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(window.localStorage.getItem(KEY)).not.toBeNull();
    window.close();
  });

  it("deletes what a refusal does not allow when the visitor accepts, then rejects and the mount is destroyed in the same turn, after an early destroy on a first visit", async () => {
    const { document, window } = page();

    const fixture = createBinding();
    const { again } = await earlyDestroyThenRemount(fixture, document);
    await again.ready;
    await settleDom();
    await fixture.client.acceptAll();
    await settleDom();
    expect(fixture.client.getSnapshot().lastPersistenceStatus).toBe(
      "confirmed",
    );
    window.localStorage.setItem("an_1", "vendor-id");

    const refusal = fixture.client.rejectAll();
    again.destroy();
    await refusal.catch(() => undefined);
    await aTurnLater();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    expect(window.localStorage.getItem(KEY)).toContain("reject-all");
    window.close();
  });

  it("deletes declared storage when a mount that asked on a first visit after an early destroy is destroyed without a choice", async () => {
    const { document, window } = page();

    const fixture = createBinding();
    const { again } = await earlyDestroyThenRemount(fixture, document);
    await again.ready;
    await settleDom();
    window.localStorage.setItem("an_3", "x");
    again.destroy();
    await aTurnLater();

    expect(window.localStorage.getItem("an_3")).toBeNull();
    window.close();
  });

  it("keeps a stored grant's storage and starts its script once when a remount is destroyed before its adoption runs", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll");
    window.localStorage.setItem("an_1", "vendor-id");

    const fixture = createBinding();
    const { again } = await earlyDestroyThenRemount(fixture, document);
    again.destroy();
    void again.ready.catch(() => undefined);
    await aTurnLater();
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");

    const last = fixture.binding.mount(fixture.mountOptions(document));
    await last.ready;
    await settleDom();

    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(fixture.client.getSnapshot().record?.method).toBe("accept-all");
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(1);
    last.destroy();
    window.close();
  });

  it("deletes what a refusal confirmed after a failed adoption does not allow when that mount is destroyed", async () => {
    const { document, window } = page();

    const adoption = vi.fn(() =>
      Promise.reject(new Error("The adoption failed.")),
    );
    const fixture = createBinding(undefined, adoption);
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();

    const again = fixture.binding.mount(fixture.mountOptions(document));
    await again.ready;
    await settleDom();
    expect(adoption).toHaveBeenCalledTimes(1);
    await fixture.client.rejectAll();
    await settleDom();
    expect(fixture.client.getSnapshot().lastPersistenceStatus).toBe(
      "confirmed",
    );

    window.localStorage.setItem("an_1", "vendor-id");
    again.destroy();
    await aTurnLater();

    expect(window.localStorage.getItem("an_1")).toBeNull();
    expect(window.localStorage.getItem(KEY)).toContain("reject-all");
    window.close();
  });

  it("keeps declared storage and restores the grant when a remount is destroyed during its adoption", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll");
    window.localStorage.setItem("an_1", "vendor-id");

    let destroyDuring: (() => void) | undefined;
    const fixture = createBinding(undefined, () => {
      const destroy = destroyDuring;
      destroyDuring = undefined;
      destroy?.();
      const adopt = fixture.client.adoptStoredDecision;
      if (adopt === undefined) throw new Error("The client cannot adopt.");
      return adopt();
    });
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();

    const during = fixture.binding.mount(fixture.mountOptions(document));
    destroyDuring = () => {
      during.destroy();
    };
    void during.ready.catch(() => undefined);
    await aTurnLater();
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");

    const last = fixture.binding.mount(fixture.mountOptions(document));
    await last.ready;
    await settleDom();

    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(document.querySelector(".oc-bar")).toBeNull();
    expect(fixture.client.getSnapshot().record?.method).toBe("accept-all");
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(1);
    last.destroy();
    window.close();
  });

  it("keeps declared storage and restores the grant when the adoption's read fails and storage recovers before the remount is destroyed", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll");
    window.localStorage.setItem("an_1", "vendor-id");

    const fixture = createBinding();
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();

    const getItem = window.localStorage.getItem.bind(window.localStorage);
    const failing = vi
      .spyOn(window.localStorage, "getItem")
      .mockImplementation((key) => {
        if (key === KEY) throw new Error("The decision store is offline.");
        return getItem(key);
      });
    const again = fixture.binding.mount(fixture.mountOptions(document));
    await again.ready;
    await aTurnLater();
    failing.mockRestore();

    // The live page could not read its decision and blocked; the vendor
    // writes again once storage is back, and the destroy must not delete it.
    window.localStorage.setItem("an_1", "vendor-id");
    again.destroy();
    await aTurnLater();
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");

    const last = fixture.binding.mount(fixture.mountOptions(document));
    await last.ready;
    await settleDom();

    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(document.querySelector(".oc-bar")).toBeNull();
    expect(fixture.client.getSnapshot().record?.method).toBe("accept-all");
    last.destroy();
    window.close();
  });

  it("deletes what a stored grant from a policy version without history does not allow when the remount is destroyed, as a page load does", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll", "policy-0");
    const stored = window.localStorage.getItem(KEY);
    expect(stored).not.toBeNull();

    const fixture = createBinding();
    const { again } = await earlyDestroyThenRemount(fixture, document);
    await again.ready;
    await settleDom();
    expect(fixture.client.getSnapshot().record?.method).toBe("accept-all");
    expect(fixture.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    window.localStorage.setItem("an_1", "vendor-id");
    again.destroy();
    await aTurnLater();

    expect(window.localStorage.getItem(KEY)).toBe(stored);
    expect(window.localStorage.getItem("an_1")).toBeNull();
    window.close();
  });

  it("keeps declared storage when the stored decision cannot be read and the remount is destroyed", async () => {
    const { document, window } = page();
    window.localStorage.setItem(KEY, "{not a decision");

    const fixture = createBinding();
    const { again } = await earlyDestroyThenRemount(fixture, document);
    await again.ready;
    await settleDom();
    window.localStorage.setItem("an_1", "vendor-id");
    again.destroy();
    await aTurnLater();

    expect(window.localStorage.getItem(KEY)).toBe("{not a decision");
    expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
    window.close();
  });

  it("presents as a normal load does when the broadcast of the adopted grant fails", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll");

    const failure = new Error("The broadcast failed.");
    const fixture = createBinding(
      undefined,
      undefined,
      undefined,
      undefined,
      () => Promise.reject(failure),
    );
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();

    const again = fixture.binding.mount(fixture.mountOptions(document));
    await expect(again.ready).resolves.toBeUndefined();
    await aTurnLater();

    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(0);
    expect(document.querySelector(".oc-root")).not.toBeNull();
    expect(fixture.client.getSnapshot().pendingGrant).toBeDefined();
    again.destroy();
    window.close();
  });

  it("broadcasts the adopted grant before its script starts", async () => {
    const { document, window } = page();
    await storeDecision(document, "acceptAll");

    const activeAtBroadcast: number[] = [];
    const fixture = createBinding(
      undefined,
      undefined,
      undefined,
      undefined,
      () => {
        activeAtBroadcast.push(
          document.querySelectorAll("script[data-oc-active-resource]").length,
        );
        return Promise.resolve();
      },
    );
    const early = fixture.binding.mount(fixture.mountOptions(document));
    early.destroy();
    void early.ready.catch(() => undefined);
    await aTurnLater();

    const again = fixture.binding.mount(fixture.mountOptions(document));
    await again.ready;
    await settleDom();

    expect(activeAtBroadcast).toEqual([0]);
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(1);
    again.destroy();
    window.close();
  });

  describe("a stored decision whose broadcast never settles", () => {
    const never = () => new Promise<void>(() => undefined);
    const openSettings = (document: Document) => {
      const link = document.createElement("a");
      link.setAttribute("href", "#privacy");
      link.setAttribute("data-oc-open-preferences", "");
      document.body.append(link);
      return link;
    };
    const click = (window: Window, element: Element | null) => {
      element?.dispatchEvent(
        new window.MouseEvent("click", {
          bubbles: true,
          cancelable: true,
        }) as unknown as Event,
      );
    };
    const active = (document: Document) =>
      document.querySelectorAll("script[data-oc-active-resource]");

    it("mounts the host at once when the adopted grant's broadcast never settles", async () => {
      const { document, window } = page();
      await storeDecision(document, "acceptAll");
      const link = openSettings(document);

      const fixture = createBinding(
        undefined,
        undefined,
        undefined,
        undefined,
        never,
      );
      const { again } = await earlyDestroyThenRemount(fixture, document);
      await aTurnLater();
      await aTurnLater();

      expect(document.querySelector(".oc-root")).not.toBeNull();
      click(window, link);
      await settleDom();
      expect(document.querySelector("dialog")?.open).toBe(true);
      expect(active(document)).toHaveLength(0);
      const snapshot = fixture.client.getSnapshot();
      expect(snapshot.grantActivation).toBe("pending");
      expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
      again.destroy();
      window.close();
    });

    it("mounts the host at once when a stored refusal is adopted and the broadcast never settles", async () => {
      const { document, window } = page();
      await storeDecision(document, "rejectAll");
      const link = openSettings(document);

      const fixture = createBinding(
        undefined,
        undefined,
        undefined,
        undefined,
        never,
      );
      const { again } = await earlyDestroyThenRemount(fixture, document);
      await expect(again.ready).resolves.toBeUndefined();
      await aTurnLater();

      expect(document.querySelector(".oc-root")).not.toBeNull();
      click(window, link);
      await settleDom();
      expect(document.querySelector("dialog")?.open).toBe(true);
      expect(active(document)).toHaveLength(0);
      again.destroy();
      window.close();
    });

    it("starts the adopted grant's script only after its broadcast settles", async () => {
      const { document, window } = page();
      await storeDecision(document, "acceptAll");

      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const activeAtBroadcast: number[] = [];
      const fixture = createBinding(
        undefined,
        undefined,
        undefined,
        undefined,
        () => {
          activeAtBroadcast.push(active(document).length);
          return held;
        },
      );
      const { again } = await earlyDestroyThenRemount(fixture, document);
      await aTurnLater();

      expect(document.querySelector(".oc-root")).not.toBeNull();
      expect(active(document)).toHaveLength(0);

      release();
      await aTurnLater();
      await aTurnLater();

      expect(active(document)).toHaveLength(1);
      expect(activeAtBroadcast).toEqual([0]);
      again.destroy();
      window.close();
    });

    it("stores a refusal made on the remount while the adopted grant's broadcast never settles", async () => {
      const { document, window } = page();
      await storeDecision(document, "acceptAll");

      const fixture = createBinding(
        undefined,
        undefined,
        undefined,
        undefined,
        never,
      );
      const { again } = await earlyDestroyThenRemount(fixture, document);
      await aTurnLater();

      // The refusal's own completion may wait for the stalled port, so the
      // store is read after a few turns instead.
      void fixture.client.rejectAll().catch(() => undefined);
      await aTurnLater();
      await aTurnLater();

      expect(window.localStorage.getItem(KEY)).toContain("reject-all");
      expect(active(document)).toHaveLength(0);
      again.destroy();
      window.close();
    });
  });

  describe("declared storage while the adopted grant's broadcast is pending", () => {
    const active = (document: Document) =>
      document.querySelectorAll("script[data-oc-active-resource]");
    const held = () => {
      let release: () => void = () => undefined;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    };
    const remountHeld = async (document: Document, window: Window) => {
      await storeDecision(document, "acceptAll");
      window.localStorage.setItem("an_1", "vendor-id");
      const hold = held();
      const fixture = createBinding(
        undefined,
        undefined,
        undefined,
        undefined,
        () => hold.promise,
      );
      const { again } = await earlyDestroyThenRemount(fixture, document);
      await aTurnLater();
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { again, fixture, hold };
    };

    it("keeps the storage a stored grant permits while the adopted grant's broadcast is pending", async () => {
      const { document, window } = page();
      const { again, fixture, hold } = await remountHeld(document, window);

      expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
      expect(active(document)).toHaveLength(0);
      expect(fixture.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );

      hold.release();
      await aTurnLater();
      await aTurnLater();

      expect(active(document)).toHaveLength(1);
      expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
      again.destroy();
      window.close();
    });

    it("keeps it when a declared resource is added while the adopted grant's broadcast is pending", async () => {
      const { document, window } = page();
      const { again, hold } = await remountHeld(document, window);

      document.body.append(declaration(document));
      await aTurnLater();
      await aTurnLater();
      expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
      expect(active(document)).toHaveLength(0);

      hold.release();
      await aTurnLater();
      await aTurnLater();

      expect(active(document)).toHaveLength(2);
      expect(window.localStorage.getItem("an_1")).toBe("vendor-id");
      again.destroy();
      window.close();
    });

    it("deletes it once the adopted grant settles to a refusal stored meanwhile", async () => {
      const { document, window } = page();
      const { again, fixture, hold } = await remountHeld(document, window);
      expect(window.localStorage.getItem("an_1")).toBe("vendor-id");

      let sequence = 0;
      const other = createOpenCookie({
        consentDurationMs: 86_400_000,
        idGenerator: (kind) => `${kind}-other-${String((sequence += 1))}`,
        now: () => NOW,
        ...policyParts(),
        store: createLocalStorageDecisionStore({
          key: KEY,
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: window.localStorage,
        }),
      });
      await other.rejectAll();
      expect(window.localStorage.getItem(KEY)).toContain("reject-all");
      expect(window.localStorage.getItem("an_1")).toBe("vendor-id");

      hold.release();
      await aTurnLater();
      await aTurnLater();

      expect(window.localStorage.getItem("an_1")).toBeNull();
      expect(active(document)).toHaveLength(0);
      expect(fixture.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
      again.destroy();
      window.close();
    });
  });
});
