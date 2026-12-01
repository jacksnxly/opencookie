import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentRuntimeTransitionEffect,
  type OpenCookie,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  type BlockedScriptControllerOptions,
  createBlockedScriptController,
  createOpenCookieBrowserBinding,
} from "./index.js";

// The edges of data-oc-start that delayed-start.test.ts leaves to the
// implementation: the browser binding's strict mount, which throws for a
// malformed value as it does for any malformed declaration; the script
// controller's own cancel on each withdrawal step; a malformed value met only
// after discovery; and a trigger that fires while a withdrawal is still being
// applied.

const NOW = 1_700_000_000_000;
const INTERACTIONS = ["pointerdown", "keydown", "touchstart", "wheel"] as const;

const settle = async (turns = 5) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

/** The site's tag manager, with data-oc-start set to `start` when given. */
function tagManager(start?: string): string {
  return [
    '<script type="text/plain" data-src="https://tags.example.test/gtm.js"',
    ' data-oc-resource="tag-manager" data-oc-category="analytics"',
    start === undefined ? "" : ` data-oc-start="${start}"`,
    "></script>",
  ].join("");
}

/** A video frame placeholder with data-oc-start, as an iframe or template. */
function videoFrame(element: "iframe" | "template"): string {
  return [
    element === "iframe" ? "<iframe" : "<template data-oc-iframe",
    ' data-src="https://video.example.test/embed"',
    ' data-oc-resource="video" data-oc-category="analytics"',
    ` data-oc-start="load"></${element}>`,
  ].join("");
}

/** A page whose readyState the test drives, as delayed-start.test.ts does. */
async function openPage(
  markup: string,
  stored: ReadonlyMap<string, string> = new Map(),
) {
  const window = new Window({ url: "https://shop.example.test/" });
  cleanups.push(() => {
    window.close();
  });
  await window.happyDOM.waitUntilComplete();
  let state: DocumentReadyState = "loading";
  Object.defineProperty(window.document, "readyState", {
    configurable: true,
    get: () => state,
  });
  for (const [key, value] of stored) window.localStorage.setItem(key, value);
  window.document.body.innerHTML = `<main><h1>Shop</h1></main>${markup}`;
  const document = window.document as unknown as Document;
  const reloads: string[] = [];
  vi.spyOn(window.location, "reload").mockImplementation(() => {
    reloads.push("reload");
  });
  // Every executable copy the page ever held, even one removed again.
  let inserted = 0;
  const count = (records: readonly MutationRecord[]) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (
          (node as Partial<Element>).getAttribute?.("data-oc-active-resource")
        )
          inserted += 1;
      }
    }
  };
  const observer = new window.MutationObserver((records) => {
    count(records as unknown as readonly MutationRecord[]);
  });
  observer.observe(window.document.documentElement, {
    childList: true,
    subtree: true,
  });
  const heading = document.querySelector("h1") as HTMLElement;
  return {
    document,
    /** Ends loading: readyState "complete", then the window's load. */
    finishLoading: () => {
      state = "complete";
      window.dispatchEvent(new window.Event("load"));
    },
    /** How many executable copies the page ever held. */
    inserted: () => {
      count(observer.takeRecords() as unknown as readonly MutationRecord[]);
      return inserted;
    },
    /** The visitor presses, types, touches and turns the wheel. */
    interactEveryWay: () => {
      for (const type of INTERACTIONS) {
        heading.dispatchEvent(
          new window.Event(type, { bubbles: true }) as unknown as Event,
        );
      }
    },
    reloads,
    window,
  };
}

/** A signal port, such as Consent Mode's. */
type Broadcast = (effect: ConsentRuntimeTransitionEffect) => Promise<void>;

/**
 * A site whose static resource policy declares the tag manager and video,
 * and whose client signals each decision through `broadcast` when given.
 */
function bindingSite(broadcast?: Broadcast) {
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "measure" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Measures how the site is used.",
        id: "analytics",
        label: "Analytics",
        operationIds: ["measure"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["thirteen-months"],
      },
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "thirteen-months" }],
  });
  if (!policy.ok) throw new Error("The test policy must be valid.");
  const resources = defineResourcePolicy({
    policy: policy.policy,
    resources: ["tag-manager", "video"].map((id) => ({
      access: "optional" as const,
      id,
      purposeIds: ["analytics"],
      serviceId: "site-tags",
    })),
    services: [{ id: "site-tags" }],
  });
  if (!resources.ok) throw new Error("The test resources must be valid.");
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: policy.policy,
    policyVersion: "policy-1",
  });
  return createOpenCookieBrowserBinding({
    createClient: (ports) =>
      createOpenCookie({
        ...(broadcast === undefined ? {} : { broadcast }),
        consentDurationMs: 86_400_000,
        idGenerator: ports.idGenerator,
        now: ports.now,
        policyHistory: [snapshot],
        policySnapshot: snapshot,
        reconcile: async (effect, context) => {
          await ports.reconcile(effect, context);
        },
        resourcePolicy: resources.resourcePolicy,
        store: createLocalStorageDecisionStore({
          key: "opencookie.delayed-start-edges",
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: ports.storage,
        }),
      }),
    now: () => NOW,
  });
}

const MALFORMED = [
  ['an empty data-oc-start=""', "tag-manager", tagManager("")],
  [
    'an unknown token, data-oc-start="onload"',
    "tag-manager",
    tagManager("onload"),
  ],
  [
    'a repeated token, data-oc-start="load load"',
    "tag-manager",
    tagManager("load load"),
  ],
  [
    'a comma list, data-oc-start="load,interaction"',
    "tag-manager",
    tagManager("load,interaction"),
  ],
  ["data-oc-start on an iframe", "video", videoFrame("iframe")],
  ["data-oc-start on an iframe template", "video", videoFrame("template")],
] as const;

describe("the browser binding's strict mount and data-oc-start", () => {
  it.each(MALFORMED)(
    "throws a TypeError for %s that names data-oc-start and the resource, before anything mounts",
    async (_case, resourceId, markup) => {
      const page = await openPage(markup);
      const site = bindingSite();

      let refusal: unknown;
      try {
        site.mount({ document: page.document }).destroy();
      } catch (error) {
        refusal = error;
      }

      expect(refusal).toBeInstanceOf(TypeError);
      expect((refusal as Error).message).toContain("data-oc-start");
      expect((refusal as Error).message).toContain(resourceId);
      expect(page.document.querySelector("[data-oc-root]")).toBeNull();
      // The refused mount holds nothing: the page mounts once it is fixed.
      page.document.querySelector("[data-oc-start]")?.remove();
      const mounted = site.mount({ document: page.document });
      await mounted.ready;
      mounted.destroy();
    },
  );

  it("refuses a malformed data-oc-start inserted later, reports it, and keeps the script inert", async () => {
    const page = await openPage("");
    page.finishLoading();
    const site = bindingSite();
    const errors: unknown[] = [];
    const mounted = site.mount({
      document: page.document,
      onError: (error) => errors.push(error),
    });
    cleanups.push(() => {
      mounted.destroy();
    });
    await mounted.ready;
    await site.client.acceptAll();
    await settle();

    page.document.body.insertAdjacentHTML("beforeend", tagManager("soon"));
    await settle();
    page.interactEveryWay();
    await settle();

    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(TypeError);
    expect(String(errors[0])).toContain("data-oc-start");
    expect(page.inserted()).toBe(0);
  });
});

describe("a script controller's waiting start", () => {
  // The runtime passes its internal start hooks, as browser-runtime.ts does;
  // only with them does a controller wait for data-oc-start.
  const controller = (page: Awaited<ReturnType<typeof openPage>>) =>
    createBlockedScriptController({
      category: "analytics",
      document: page.document,
      interacted: () => false,
      resourceId: "tag-manager",
      startLate: () => true,
    } as unknown as BlockedScriptControllerOptions);

  it("starts once at its first trigger when nothing cancels it", async () => {
    const page = await openPage(tagManager("load interaction"));
    const tags = controller(page);

    await tags.start();
    expect(await tags.discover()).toBe("active");
    expect(page.inserted()).toBe(0);

    page.interactEveryWay();
    page.finishLoading();
    expect(page.inserted()).toBe(1);
    expect(await tags.discover()).toBe("active");
  });

  it.each(["stop", "block", "cleanup"] as const)(
    "never starts after the controller's %s, whatever trigger follows",
    async (operation) => {
      const page = await openPage(tagManager("load interaction"));
      const tags = controller(page);
      await tags.start();
      expect(await tags.discover()).toBe("active");

      await tags[operation]();
      expect(await tags.discover()).toBe("blocked");
      page.finishLoading();
      page.interactEveryWay();
      await settle();

      expect(page.inserted()).toBe(0);
    },
  );

  it("never starts a source whose data-oc-start is malformed, which only an element added after discovery can carry, and still starts the others", async () => {
    const page = await openPage(`${tagManager("soon")}${tagManager()}`);
    const tags = controller(page);

    await tags.start();
    page.finishLoading();
    page.interactEveryWay();
    await settle();

    expect(page.inserted()).toBe(1);
    expect(await tags.discover()).toBe("partial");
  });
});

describe("a script controller created without the runtime's hooks", () => {
  const bare = (page: Awaited<ReturnType<typeof openPage>>) =>
    createBlockedScriptController({
      category: "analytics",
      document: page.document,
      resourceId: "tag-manager",
    });

  it("starts a data-oc-start source when start() runs and reports it", async () => {
    const page = await openPage(tagManager("interaction"));
    const tags = bare(page);

    const result = await tags.start();

    expect(page.inserted()).toBe(1);
    expect(result.irreversibleEffects).toEqual(["script-effects-may-persist"]);
    expect(await tags.discover()).toBe("active");
    page.interactEveryWay();
    expect(page.inserted()).toBe(1);
  });

  it("inserts nothing for a malformed value", async () => {
    const page = await openPage(tagManager("soon"));
    const tags = bare(page);

    const result = await tags.start();
    page.finishLoading();
    page.interactEveryWay();
    await settle();

    expect(page.inserted()).toBe(0);
    expect(result.irreversibleEffects).toEqual([]);
  });
});

interface Started {
  readonly client: OpenCookie;
  readonly destroy: () => void;
  readonly ready: Promise<void>;
}

/** One way a site starts OpenCookie on a page, with its signal port. */
type Entry = (
  page: Awaited<ReturnType<typeof openPage>>,
  broadcast: Broadcast,
  errors: unknown[],
) => Started;

const viaBootstrap: Entry = (page, broadcast, errors) =>
  bootstrapOpenCookie({
    broadcast,
    document: page.document,
    now: () => NOW,
    onError: (error) => errors.push(error),
  });

const viaBinding: Entry = (page, broadcast, errors) => {
  const site = bindingSite(broadcast);
  const mounted = site.mount({
    document: page.document,
    onError: (error) => errors.push(error),
  });
  return {
    client: site.client,
    destroy: () => {
      mounted.destroy();
    },
    ready: mounted.ready,
  };
};

describe.each([
  ["bootstrapOpenCookie", viaBootstrap],
  ["createOpenCookieBrowserBinding", viaBinding],
] as const)("a trigger during a withdrawal through %s", (_route, entry) => {
  it("does not start a waiting script once the withdrawal is decided, though its stop has not run yet, and reloads nothing", async () => {
    // An earlier visit on which the visitor accepted everything.
    const earlier = await openPage(tagManager("load"));
    earlier.finishLoading();
    const first = entry(earlier, () => Promise.resolve(), []);
    cleanups.push(() => {
      first.destroy();
    });
    await first.ready;
    await first.client.acceptAll();
    await settle();
    const stored = new Map<string, string>();
    for (
      let index = 0;
      index < earlier.window.localStorage.length;
      index += 1
    ) {
      const key = earlier.window.localStorage.key(index);
      if (key !== null) {
        stored.set(key, earlier.window.localStorage.getItem(key) ?? "");
      }
    }
    first.destroy();

    // The visitor comes back; the page is still loading.
    const page = await openPage(tagManager("load"), stored);
    let holdNext = false;
    let release = () => {};
    let held = () => {};
    const withdrawalHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    const errors: unknown[] = [];
    // The withdrawal's signal is slow, so its reconcile waits behind it.
    const started = entry(
      page,
      async (effect) => {
        if (!holdNext || effect.runtime.permittedPurposeIds.length > 0) return;
        holdNext = false;
        held();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      errors,
    );
    cleanups.push(() => {
      started.destroy();
    });
    await started.ready;
    await settle();
    expect(page.inserted()).toBe(0);

    holdNext = true;
    const rejected = started.client.rejectAll();
    await withdrawalHeld;
    expect(
      started.client
        .getSnapshot()
        .runtime.effectiveAccess.resources.find(
          ({ resourceId }) => resourceId === "tag-manager",
        )?.access,
    ).toBe("blocked");
    page.finishLoading();
    page.interactEveryWay();
    await settle();
    expect(page.inserted()).toBe(0);

    release();
    await rejected;
    await settle();
    expect(page.inserted()).toBe(0);
    expect(page.reloads).toEqual([]);
    expect(errors).toEqual([]);
  });
});

/** The choices an earlier visit stored after Accept all, for `markup`. */
async function earlierAcceptAll(markup: string, entry: Entry) {
  const earlier = await openPage(markup);
  earlier.finishLoading();
  const first = entry(earlier, () => Promise.resolve(), []);
  cleanups.push(() => {
    first.destroy();
  });
  await first.ready;
  await first.client.acceptAll();
  await settle();
  const stored = new Map<string, string>();
  for (let index = 0; index < earlier.window.localStorage.length; index += 1) {
    const key = earlier.window.localStorage.key(index);
    if (key !== null) {
      stored.set(key, earlier.window.localStorage.getItem(key) ?? "");
    }
  }
  first.destroy();
  return stored;
}

/** A returning visitor's page, started through `entry`, still loading. */
async function returningVisit(markup: string, entry: Entry) {
  const stored = await earlierAcceptAll(markup, entry);
  const page = await openPage(markup, stored);
  const errors: unknown[] = [];
  const started = entry(page, () => Promise.resolve(), errors);
  cleanups.push(() => {
    started.destroy();
  });
  await started.ready;
  await settle();
  return { errors, page, started };
}

/**
 * Watches the window's load and interaction listeners from now on. The
 * function it returns lists the types of those still registered: neither
 * removed nor aborted.
 */
function watchWindowListeners(page: Awaited<ReturnType<typeof openPage>>) {
  const watched = new Set<string>(["load", ...INTERACTIONS]);
  interface Registration {
    readonly capture: boolean;
    readonly listener: unknown;
    removed: boolean;
    readonly signal: AbortSignal | undefined;
    readonly type: string;
  }
  const registrations: Registration[] = [];
  const view = page.window as unknown as {
    addEventListener: (...args: unknown[]) => void;
    removeEventListener: (...args: unknown[]) => void;
  };
  const add = view.addEventListener.bind(view);
  const remove = view.removeEventListener.bind(view);
  const captureOf = (options: unknown): boolean =>
    options === true ||
    (typeof options === "object" &&
      options !== null &&
      (options as AddEventListenerOptions).capture === true);
  view.addEventListener = (type, listener, options) => {
    if (typeof type === "string" && watched.has(type)) {
      registrations.push({
        capture: captureOf(options),
        listener,
        removed: false,
        signal: (options as AddEventListenerOptions | undefined)?.signal,
        type,
      });
    }
    add(type, listener, options);
  };
  view.removeEventListener = (type, listener, options) => {
    for (const registration of registrations) {
      if (
        registration.type === type &&
        registration.listener === listener &&
        registration.capture === captureOf(options)
      ) {
        registration.removed = true;
      }
    }
    remove(type, listener, options);
  };
  return () =>
    registrations
      .filter(
        (registration) =>
          !registration.removed && registration.signal?.aborted !== true,
      )
      .map(({ type }) => type);
}

describe.each([
  ["bootstrapOpenCookie", viaBootstrap],
  ["createOpenCookieBrowserBinding", viaBinding],
] as const)("what the delayed start pins through %s", (_route, entry) => {
  it("never starts a source detached while it waits, and starts it once it is attached again", async () => {
    const markup = `<div id="wrapper">${tagManager("load")}</div>`;
    const { page } = await returningVisit(markup, entry);
    expect(page.inserted()).toBe(0);
    const wrapper = page.document.getElementById("wrapper") as HTMLElement;
    wrapper.remove();
    await settle();

    page.finishLoading();
    await settle();

    expect(page.inserted()).toBe(0);
    expect(wrapper.querySelector("[data-oc-active-resource]")).toBeNull();
    expect(page.document.querySelector("[data-oc-active-resource]")).toBeNull();

    page.document.body.append(wrapper);
    await settle();

    expect(page.inserted()).toBe(1);
    expect(
      page.document.querySelectorAll("[data-oc-active-resource]"),
    ).toHaveLength(1);
  });

  it("starts a script waiting for interaction at a press that a page handler stops from bubbling", async () => {
    const { page } = await returningVisit(tagManager("interaction"), entry);
    const heading = page.document.querySelector("h1") as HTMLElement;
    heading.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
    });
    expect(page.inserted()).toBe(0);

    heading.dispatchEvent(
      new page.window.Event("pointerdown", { bubbles: true }) as never,
    );
    await settle();

    expect(page.inserted()).toBe(1);
  });

  it("counts a stopped press made before a grant as the visitor's interaction", async () => {
    const page = await openPage(tagManager("interaction"));
    page.finishLoading();
    const errors: unknown[] = [];
    const started = entry(page, () => Promise.resolve(), errors);
    cleanups.push(() => {
      started.destroy();
    });
    await started.ready;
    const heading = page.document.querySelector("h1") as HTMLElement;
    heading.addEventListener("keydown", (event) => {
      event.stopPropagation();
    });
    heading.dispatchEvent(
      new page.window.Event("keydown", { bubbles: true }) as never,
    );

    await started.client.acceptAll();
    await settle();

    expect(page.inserted()).toBe(1);
    expect(errors).toEqual([]);
  });

  it("leaves no load or interaction listener on the window once the runtime is destroyed", async () => {
    const markup = tagManager("load interaction");
    const stored = await earlierAcceptAll(markup, entry);
    const page = await openPage(markup, stored);
    const remaining = watchWindowListeners(page);
    const started = entry(page, () => Promise.resolve(), []);
    cleanups.push(() => {
      started.destroy();
    });
    await started.ready;
    await settle();
    // The tracker sees the runtime's listeners while it lives.
    expect(remaining().length).toBeGreaterThan(0);

    started.destroy();
    await settle();

    expect(remaining()).toEqual([]);
  });

  it("counts a press the visitor made before the runtime was ready", async () => {
    const markup = tagManager("interaction");
    const stored = await earlierAcceptAll(markup, entry);
    const page = await openPage(markup, stored);
    const started = entry(page, () => Promise.resolve(), []);
    cleanups.push(() => {
      started.destroy();
    });
    page.interactEveryWay();
    await started.ready;
    await settle();

    expect(page.inserted()).toBe(1);
  });
});

describe("a runtime that fails while it is built", () => {
  it("leaves no load or interaction listener on the window", async () => {
    const page = await openPage(tagManager("load interaction"));
    const remaining = watchWindowListeners(page);

    expect(() =>
      bootstrapOpenCookie({
        document: page.document,
        googleConsentMode: {
          command: () => {
            throw new Error("gtag is not ready");
          },
          purposeMapping: { analyticsStoragePurposeIds: ["analytics"] },
        },
        now: () => NOW,
      }),
    ).toThrow(
      "Google Consent Mode defaults failed with status command-failed.",
    );
    await settle();

    expect(remaining()).toEqual([]);
  });
});
