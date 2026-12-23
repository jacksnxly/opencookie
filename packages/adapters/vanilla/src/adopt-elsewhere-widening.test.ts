import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type DecisionStore,
  type OpenCookieAdoptionResult,
  type OpenCookie,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createOpenCookieBrowserBinding } from "./index.js";

// Another tab widens its grant while this tab holds a grant for analytics.
// This tab adopts the widening as a pending grant: what it already permitted
// stays (no reload, no deleted storage, no second start) until the new
// broadcast settles, then the added purpose starts once.

const KEY = "opencookie.widening.test";
const NOW = 1_700_000_000_000;

const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 50));

function declare(document: Document, purpose: string, prefix: string) {
  const script = document.createElement("script");
  script.type = "text/plain";
  script.dataset["ocCategory"] = purpose;
  script.dataset["ocResource"] = `${purpose}-script`;
  script.dataset["ocStores"] = `local:${prefix}_*`;
  script.textContent = `globalThis.__widening_${purpose} = true`;
  document.body.append(script);
}

// A store whose write takes a while, as a remote store's would.
function slowWrites(
  holds: {
    readonly answerMs?: number | undefined;
    readonly writeMs?: number | undefined;
  },
  store: DecisionStore,
): DecisionStore {
  return {
    ...store,
    compareAndSet: async (expected, next) => {
      if (holds.writeMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, holds.writeMs));
      }
      const { answerMs } = holds;
      const answer = await store.compareAndSet(expected, next);
      if (answerMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, answerMs));
      }
      return answer;
    },
  };
}

function openTab(name: string, shared: Map<string, string>) {
  const window = new Window({ url: "https://shop.example.test/" });
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: globalThis.BroadcastChannel,
  });
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  const document = window.document as unknown as Document;
  // The decision key is one store every tab shares; other keys stay per tab.
  const own = window.localStorage;
  const getItem = own.getItem.bind(own);
  const setItem = own.setItem.bind(own);
  const removeItem = own.removeItem.bind(own);
  vi.spyOn(own, "getItem").mockImplementation((key) =>
    key === KEY ? (shared.get(key) ?? null) : getItem(key),
  );
  vi.spyOn(own, "setItem").mockImplementation((key, value) => {
    if (key === KEY) shared.set(key, value);
    else setItem(key, value);
  });
  vi.spyOn(own, "removeItem").mockImplementation((key) => {
    if (key === KEY) shared.delete(key);
    else removeItem(key);
  });
  declare(document, "analytics", "an");
  declare(document, "marketing", "mk");
  const holds: {
    broadcast?: Promise<void>;
    failBroadcast?: boolean;
    writeMs?: number | undefined;
    answerMs?: number | undefined;
  } = {};
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: ["analytics", "marketing"].map((id) => ({
      dataCategoryIds: ["usage-event"],
      disclosure: "Understand aggregate site usage.",
      id,
      label: id,
      operationIds: ["aggregate-measurement"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["session"],
    })),
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: ["analytics", "marketing"].map((id) => ({
      access: "optional" as const,
      id: `${id}-script`,
      purposeIds: [id],
      serviceId: "measurement-service",
    })),
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) throw new Error("Test resource policy invalid.");
  let client: OpenCookie | undefined;
  // The client's own look at the store, and one that can stand in for it.
  const adoption: {
    override?: (() => Promise<OpenCookieAdoptionResult>) | undefined;
    own: () => Promise<OpenCookieAdoptionResult>;
  } = { own: () => Promise.resolve("unavailable") };
  const binding = createOpenCookieBrowserBinding({
    createClient: (ports) => {
      const created = createOpenCookie({
        broadcast: () =>
          holds.failBroadcast
            ? Promise.reject(new Error("broadcast failed"))
            : (holds.broadcast ?? Promise.resolve()),
        consentDurationMs: 86_400_000,
        idGenerator: (kind) => `${kind}-${name}-${ports.idGenerator(kind)}`,
        now: ports.now,
        policySnapshot: createPolicySnapshot({
          catalogueRevision: "catalogue-1",
          policy: policy.policy,
          policyVersion: "policy-1",
        }),
        reconcile: ports.reconcile,
        resourcePolicy: resourcePolicy.resourcePolicy,
        store: slowWrites(
          holds,
          createLocalStorageDecisionStore({
            key: KEY,
            schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
            storage: ports.storage,
          }),
        ),
      });
      adoption.own = created.adoptStoredDecision;
      client = Object.freeze({
        ...created,
        adoptStoredDecision: () => (adoption.override ?? adoption.own)(),
      });
      return client;
    },
    now: () => NOW,
  });
  if (client === undefined) throw new Error("Client factory was not invoked.");
  const active = () =>
    document.querySelectorAll("script[data-oc-active-resource]").length;
  return { active, adoption, binding, client, document, holds, reload, window };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("adopting another tab's widening", () => {
  it("a mounted page that adopts another tab's widening keeps what it already permitted", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const pageMount = page.binding.mount({ document: page.document });
    await pageMount.ready;
    const other = openTab("other", shared);
    const otherMount = other.binding.mount({ document: other.document });
    await otherMount.ready;

    await other.client.savePreferences(["analytics"]);
    await vi.waitFor(
      () => {
        expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
          "analytics",
        ]);
      },
      { interval: 50, timeout: 2_000 },
    );
    await settle();
    page.window.localStorage.setItem("an_1", "vendor-id");
    expect(page.active()).toBe(1);

    const held: { release: () => void } = { release: () => undefined };
    page.holds.broadcast = new Promise<void>((resolve) => {
      held.release = resolve;
    });
    await other.client.savePreferences(["analytics", "marketing"]);
    await vi.waitFor(
      () => {
        expect(page.client.getSnapshot().pendingGrant?.phase).toBe("broadcast");
      },
      { interval: 50, timeout: 2_000 },
    );
    await settle();

    expect(page.reload).not.toHaveBeenCalled();
    expect(page.window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(page.active()).toBe(1);

    held.release();
    await vi.waitFor(
      () => {
        expect(page.active()).toBe(2);
      },
      { interval: 50, timeout: 2_000 },
    );
    await settle();

    expect(page.active()).toBe(2);
    expect(page.reload).not.toHaveBeenCalled();
    expect(page.window.localStorage.getItem("an_1")).toBe("vendor-id");

    pageMount.destroy();
    otherMount.destroy();
    page.window.close();
    other.window.close();
  });

  it("keeps what the page permitted when another tab's load stages the stored grant during the widening", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const pageMount = page.binding.mount({ document: page.document });
    await pageMount.ready;
    const other = openTab("other", shared);
    const otherMount = other.binding.mount({ document: other.document });
    await otherMount.ready;
    await other.client.savePreferences(["analytics"]);
    await vi.waitFor(
      () => {
        expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
          "analytics",
        ]);
      },
      { interval: 50, timeout: 2_000 },
    );
    await settle();
    page.window.localStorage.setItem("an_1", "vendor-id");
    expect(page.active()).toBe(1);

    const held: { release: () => void } = { release: () => undefined };
    page.holds.broadcast = new Promise<void>((resolve) => {
      held.release = resolve;
    });
    await other.client.savePreferences(["analytics", "marketing"]);
    await vi.waitFor(
      () => {
        expect(page.client.getSnapshot().pendingGrant?.phase).toBe("broadcast");
      },
      { interval: 50, timeout: 2_000 },
    );
    // A third tab loads and stages the stored grant while the page waits.
    const third = openTab("third", shared);
    third.holds.broadcast = new Promise<void>(() => undefined);
    const thirdMount = third.binding.mount({ document: third.document });
    void thirdMount.ready.catch(() => undefined);
    await vi.waitFor(
      () => {
        expect(shared.get(KEY)).toContain("pendingGrant");
      },
      { interval: 50, timeout: 2_000 },
    );

    held.release();
    await settle();
    await settle();

    expect(page.window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(page.active()).toBe(1);
    expect(page.reload).not.toHaveBeenCalled();

    pageMount.destroy();
    otherMount.destroy();
    thirdMount.destroy();
    page.window.close();
    other.window.close();
    third.window.close();
  });

  it.each([
    ["through a widening that cannot activate", true],
    ["adopted directly", false],
  ] as const)(
    "reloads the tab once when a refusal reaches it %s",
    async (_name, widening) => {
      const shared = new Map<string, string>();
      const page = openTab("page", shared);
      const pageMount = page.binding.mount({ document: page.document });
      await pageMount.ready;
      const other = openTab("other", shared);
      const otherMount = other.binding.mount({ document: other.document });
      await otherMount.ready;
      await other.client.savePreferences(["analytics"]);
      await vi.waitFor(
        () => {
          expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
            ["analytics"],
          );
        },
        { interval: 50, timeout: 2_000 },
      );
      await settle();
      expect(page.active()).toBe(1);
      expect(page.reload).not.toHaveBeenCalled();

      const held: { release: () => void } = { release: () => undefined };
      if (widening) {
        page.holds.broadcast = new Promise<void>((resolve) => {
          held.release = resolve;
        });
        await other.client.savePreferences(["analytics", "marketing"]);
        await vi.waitFor(
          () => {
            expect(page.client.getSnapshot().pendingGrant?.phase).toBe(
              "broadcast",
            );
          },
          { interval: 50, timeout: 2_000 },
        );
      }
      await other.client.rejectAll();
      if (widening) {
        held.release();
      }
      await vi.waitFor(
        () => {
          expect(page.client.getSnapshot().record?.method).toBe("reject-all");
        },
        { interval: 50, timeout: 3_000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 2_500));

      expect(page.reload).toHaveBeenCalledTimes(1);
      pageMount.destroy();
      otherMount.destroy();
      page.window.close();
      other.window.close();
    },
    15_000,
  );

  it.each([
    ["hangs", "hang"],
    ["rejects", "reject"],
    ["settles", "settle"],
  ] as const)(
    "stops what an adopted decision revokes at once while its broadcast %s, and reloads once",
    async (_name, mode) => {
      const shared = new Map<string, string>();
      const page = openTab("page", shared);
      const pageMount = page.binding.mount({
        document: page.document,
        onError: () => undefined,
      });
      await pageMount.ready;
      const other = openTab("other", shared);
      const otherMount = other.binding.mount({ document: other.document });
      await otherMount.ready;
      await other.client.savePreferences(["analytics"]);
      await vi.waitFor(
        () => {
          expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
            ["analytics"],
          );
        },
        { interval: 50, timeout: 2_000 },
      );
      await settle();
      page.window.localStorage.setItem("an_1", "vendor-id");
      expect(page.active()).toBe(1);
      expect(page.reload).not.toHaveBeenCalled();

      if (mode === "hang") page.holds.broadcast = new Promise<void>(() => {});
      if (mode === "reject") page.holds.failBroadcast = true;
      await other.client.savePreferences(["marketing"]);
      await vi.waitFor(
        () => {
          expect(page.reload).toHaveBeenCalledTimes(1);
        },
        { interval: 50, timeout: 3_000 },
      );
      await settle();
      await settle();

      expect(page.window.localStorage.getItem("an_1")).toBeNull();
      expect(
        page.document.querySelectorAll(
          'script[data-oc-active-resource="analytics-script"]',
        ).length,
      ).toBe(0);
      if (mode !== "settle") {
        expect(
          page.document.querySelectorAll(
            'script[data-oc-active-resource="marketing-script"]',
          ).length,
        ).toBe(0);
      }
      expect(page.reload).toHaveBeenCalledTimes(1);
      pageMount.destroy();
      otherMount.destroy();
      page.window.close();
      other.window.close();
    },
  );

  it("settles an adopted grant that met another tab's staged restore once that restore ends at the same value", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const pageMount = page.binding.mount({ document: page.document });
    await pageMount.ready;
    const other = openTab("other", shared);
    const otherMount = other.binding.mount({ document: other.document });
    await otherMount.ready;
    await other.client.savePreferences(["analytics"]);
    await vi.waitFor(
      () => {
        expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
          "analytics",
        ]);
      },
      { interval: 50, timeout: 2_000 },
    );
    await settle();
    page.window.localStorage.setItem("an_1", "vendor-id");

    const pageHeld: { release: () => void } = { release: () => undefined };
    page.holds.broadcast = new Promise<void>((resolve) => {
      pageHeld.release = resolve;
    });
    await other.client.savePreferences(["analytics", "marketing"]);
    await vi.waitFor(
      () => {
        expect(page.client.getSnapshot().pendingGrant?.phase).toBe("broadcast");
      },
      { interval: 20, timeout: 2_000 },
    );
    // A third tab loads and stages its restore of that state.
    const third = openTab("third", shared);
    const thirdHeld: { release: () => void } = { release: () => undefined };
    third.holds.broadcast = new Promise<void>((resolve) => {
      thirdHeld.release = resolve;
    });
    const thirdMount = third.binding.mount({ document: third.document });
    void thirdMount.ready.catch(() => undefined);
    await vi.waitFor(
      () => {
        expect(shared.get(KEY)).toContain("pendingGrant");
      },
      { interval: 10, timeout: 2_000 },
    );
    const storageEvent = () =>
      page.window.dispatchEvent(
        new page.window.StorageEvent("storage", { key: KEY }),
      );
    storageEvent();
    pageHeld.release();
    await settle();
    thirdHeld.release();
    await vi.waitFor(
      () => {
        expect(shared.get(KEY)).not.toContain("pendingGrant");
      },
      { interval: 10, timeout: 2_000 },
    );
    storageEvent();
    await vi.waitFor(
      () => {
        expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
          "analytics",
          "marketing",
        ]);
      },
      { interval: 50, timeout: 4_000 },
    );
    await settle();

    expect(page.client.getSnapshot().pendingGrant).toBeUndefined();
    expect(page.window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(page.active()).toBe(2);
    expect(page.reload).not.toHaveBeenCalled();
    pageMount.destroy();
    otherMount.destroy();
    thirdMount.destroy();
    page.window.close();
    other.window.close();
    third.window.close();
  }, 15_000);
});

describe("a refusal another tab's start overwrote with an older copy", () => {
  it("goes back every time the same older copy lands on it", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    // Without a script that ran, the refusal itself asks for no reload.
    for (const script of page.document.querySelectorAll("script")) {
      script.remove();
    }
    const mount = page.binding.mount({ document: page.document });
    await mount.ready;
    await page.client.acceptAll();
    await settle();
    const accepted = shared.get(KEY) ?? "";
    await page.client.rejectAll();
    await settle();
    const refused = shared.get(KEY);
    expect(refused).not.toBe(accepted);

    for (let overwrite = 0; overwrite < 3; overwrite += 1) {
      shared.set(KEY, accepted);
      page.window.dispatchEvent(new page.window.Event("storage"));
      await vi.waitFor(
        () => {
          expect(shared.get(KEY)).toBe(refused);
        },
        { interval: 50, timeout: 2_000 },
      );
      await settle();
    }

    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.reload).not.toHaveBeenCalled();
    mount.destroy();
  });
});

describe("a choice made while an older copy is being put right", () => {
  // The slow store takes the older copy's repair late, or answers late.
  it.each(["writeMs", "answerMs"] as const)(
    "is never undone (%s)",
    async (slow) => {
      const shared = new Map<string, string>();
      const page = openTab("page", shared);
      for (const script of page.document.querySelectorAll("script")) {
        script.remove();
      }
      const mount = page.binding.mount({ document: page.document });
      await mount.ready;
      await page.client.acceptAll();
      await settle();
      const accepted = shared.get(KEY) ?? "";
      await page.client.savePreferences(["analytics"]);
      await settle();
      const partial = shared.get(KEY) ?? "";

      page.holds[slow] = 400;
      shared.set(KEY, accepted);
      page.window.dispatchEvent(new page.window.Event("storage"));
      await new Promise((resolve) => setTimeout(resolve, 700));
      // The new choice does not wait for the slow repair.
      page.holds[slow] = undefined;
      await page.client.rejectAll();
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const { lastPersistenceStatus, runtime } = page.client.getSnapshot();
      const refused = shared.get(KEY);
      expect(runtime.permittedPurposeIds).toEqual([]);
      expect(lastPersistenceStatus).toBe("confirmed");

      shared.set(KEY, partial);
      page.window.dispatchEvent(new page.window.Event("storage"));
      await new Promise((resolve) => setTimeout(resolve, 1_000));

      expect(shared.get(KEY)).toBe(refused);
      expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      mount.destroy();
    },
  );
});

describe("the same decision stored again in another spelling", () => {
  it("keeps what is still allowed when the page's banner goes", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const mount = page.binding.mount({ document: page.document });
    await mount.ready;
    await page.client.savePreferences(["analytics"]);
    await settle();
    page.window.localStorage.setItem("an_1", "vendor-id");

    const stored: unknown = JSON.parse(shared.get(KEY) ?? "");
    shared.set(KEY, JSON.stringify(stored, null, 2));
    page.window.dispatchEvent(new page.window.Event("storage"));
    await new Promise((resolve) => setTimeout(resolve, 800));
    mount.destroy();
    await settle();

    expect(page.window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(page.reload).not.toHaveBeenCalled();
  });

  it("keeps what is still allowed when the banner goes while another tab saves a wider choice", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const mount = page.binding.mount({ document: page.document });
    await mount.ready;
    await page.client.savePreferences(["analytics"]);
    await settle();
    page.window.localStorage.setItem("an_1", "vendor-id");
    const other = openTab("other", shared);
    const otherMount = other.binding.mount({ document: other.document });
    await otherMount.ready;
    await settle();
    other.holds.broadcast = new Promise<void>(() => undefined);
    void other.client.acceptAll();
    await settle();
    expect(shared.get(KEY)).toContain('"kind":"decision"');
    page.window.dispatchEvent(new page.window.Event("storage"));
    await new Promise((resolve) => setTimeout(resolve, 800));
    mount.destroy();
    await settle();

    expect(page.window.localStorage.getItem("an_1")).toBe("vendor-id");
    expect(page.reload).not.toHaveBeenCalled();
    otherMount.destroy();
  });

  it("keeps what is still allowed after an older copy was put right before the page read its own", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const mount = page.binding.mount({ document: page.document });
    await mount.ready;
    await page.client.acceptAll();
    await settle();
    const accepted = shared.get(KEY) ?? "";
    // The older copy lands in the moment the page reads what it has saved.
    const stop = page.client.subscribe(() => {
      const { lastPersistenceStatus, record } = page.client.getSnapshot();
      if (record?.revision === 2 && lastPersistenceStatus === "confirmed") {
        shared.set(KEY, accepted);
      }
    });
    await page.client.savePreferences(["analytics"]);
    await settle();
    stop();
    expect(shared.get(KEY)).toBe(accepted);
    page.window.localStorage.setItem("an_1", "vendor-id");
    page.window.dispatchEvent(new page.window.Event("storage"));
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(shared.get(KEY)).not.toBe(accepted);
    mount.destroy();
    await settle();

    expect(page.window.localStorage.getItem("an_1")).toBe("vendor-id");
  });

  it.each([
    ["cannot answer while a refusal is being stored", false],
    ["fails", true],
  ])(
    "does not reload for a value it knows when the look %s",
    async (_name, fails) => {
      const shared = new Map<string, string>();
      const page = openTab("page", shared);
      const mount = page.binding.mount({ document: page.document });
      await mount.ready;
      await page.client.savePreferences([]);
      await page.client.savePreferences(["analytics"]);
      await settle();
      const known = shared.get(KEY);
      const look = vi.fn(() =>
        fails
          ? Promise.reject(new Error("store unavailable"))
          : Promise.resolve("unavailable" as const),
      );
      page.adoption.override = look;
      page.window.dispatchEvent(new page.window.Event("storage"));
      await vi.waitFor(
        () => {
          expect(look).toHaveBeenCalled();
        },
        { interval: 20, timeout: 2_000 },
      );
      await settle();

      expect(shared.get(KEY)).toBe(known);
      expect(page.reload).not.toHaveBeenCalled();
      mount.destroy();
    },
  );

  it("looks no further at a value it knows once its own choice is settled", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const mount = page.binding.mount({ document: page.document });
    await mount.ready;
    await page.client.savePreferences(["analytics"]);
    await settle();
    const look = vi.fn(page.adoption.own);
    page.adoption.override = look;
    for (let event = 0; event < 3; event += 1) {
      page.window.dispatchEvent(new page.window.Event("storage"));
      await new Promise((resolve) => setTimeout(resolve, 700));
    }

    expect(look).toHaveBeenCalledTimes(1);
    mount.destroy();
  });

  it("keeps nothing when the store is emptied right after the page has looked", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const mount = page.binding.mount({ document: page.document });
    await mount.ready;
    await page.client.savePreferences(["analytics"]);
    await settle();
    page.window.localStorage.setItem("an_1", "vendor-id");
    const look = vi.fn(async () => {
      const result = await page.adoption.own();
      shared.delete(KEY);
      return result;
    });
    page.adoption.override = look;
    page.window.dispatchEvent(new page.window.Event("storage"));
    await vi.waitFor(
      () => {
        expect(look).toHaveBeenCalled();
      },
      { interval: 20, timeout: 2_000 },
    );
    await settle();
    page.adoption.override = undefined;
    mount.destroy();
    await settle();

    expect(page.window.localStorage.getItem("an_1")).toBeNull();
  });

  it("keeps nothing when a decision this page has not heard of is stored", async () => {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const mount = page.binding.mount({ document: page.document });
    await mount.ready;
    await page.client.acceptAll();
    await settle();
    const accepted = shared.get(KEY) ?? "";
    await page.client.savePreferences(["analytics"]);
    await settle();
    page.window.localStorage.setItem("an_1", "vendor-id");

    // The older copy is put right, and then something else is stored.
    shared.set(KEY, accepted);
    page.window.dispatchEvent(new page.window.Event("storage"));
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(shared.get(KEY)).not.toBe(accepted);
    shared.set(KEY, "another decision");
    mount.destroy();
    await settle();

    expect(page.window.localStorage.getItem("an_1")).toBeNull();
  });
});

describe("a banner mounted again while the store holds what the page has not adopted", () => {
  // The first banner goes, the store changes, and the next banner reads it.
  async function remounted(stored: "a refusal" | "nothing") {
    const shared = new Map<string, string>();
    const page = openTab("page", shared);
    const first = page.binding.mount({ document: page.document });
    await first.ready;
    await page.client.acceptAll();
    await settle();
    const accepted = shared.get(KEY) ?? "";
    first.destroy();
    await settle();
    if (stored === "nothing") {
      shared.delete(KEY);
    } else {
      const other = openTab("other", shared);
      const mount = other.binding.mount({ document: other.document });
      await mount.ready;
      await other.client.rejectAll();
      await settle();
      mount.destroy();
    }
    const changed = shared.get(KEY);
    const second = page.binding.mount({ document: page.document });
    await second.ready;
    page.reload.mockClear();
    const store = async (value: string | undefined) => {
      if (value === undefined) shared.delete(KEY);
      else shared.set(KEY, value);
      page.window.dispatchEvent(new page.window.Event("storage"));
      await new Promise((resolve) => setTimeout(resolve, 800));
    };
    return { accepted, changed, page, second, store };
  }

  it.each(["a refusal", "nothing"] as const)(
    "hears %s that comes back after the accepted copy",
    async (stored) => {
      const { accepted, changed, page, second, store } =
        await remounted(stored);
      await store(accepted);
      await store(changed);

      const { permittedPurposeIds } = page.client.getSnapshot().runtime;
      expect(
        permittedPurposeIds.length === 0 || page.reload.mock.calls.length > 0,
      ).toBe(true);
      second.destroy();
    },
  );
});
