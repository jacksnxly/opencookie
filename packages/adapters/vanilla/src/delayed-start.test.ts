import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type OpenCookie,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startAutoBootstrapInTurns } from "./auto-bootstrap.js";
import {
  bootstrapOpenCookie,
  createOpenCookieBrowserBinding,
  OPENCOOKIE_CHANGE_EVENT,
  type BootstrapOpenCookieOptions,
  type OpenCookieChangeDetail,
} from "./index.js";

// A site may delay a heavy declared script, such as a tag manager, until the
// page has loaded or the visitor first interacts: data-oc-start="load",
// "interaction", or "load interaction" for whichever comes first. Consent
// gates it as before. It waits only while its purpose is permitted; a
// withdrawal or a teardown before its trigger means it never runs and nothing
// reloads; once it has run, turning it off reloads the page as for any
// started script. The purpose is permitted, its storage kept and the change
// announced at the grant: only the script waits. A malformed value refuses
// the declaration as any bad declaration is refused.
//
// Each page here lets happy-dom's own window load pass before the test
// begins, then reports the readyState the test sets, so the only load it sees
// is the one the test fires.

const NOW = 1_700_000_000_000;
const TAG_MANAGER_URL = "https://tags.example.test/gtm.js";
/** The key the tag manager writes, which its declaration names. */
const VENDOR_KEY = "_tm_id";
const BINDING_KEY = "opencookie.delayed-start";

const INTERACTIONS = ["pointerdown", "keydown", "touchstart", "wheel"] as const;
type Interaction = (typeof INTERACTIONS)[number] | "pointermove" | "scroll";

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

/** The site's tag manager, delayed by data-oc-start when it is given. */
function tagManager(start?: string): string {
  return [
    `<script type="text/plain" data-src="${TAG_MANAGER_URL}"`,
    ' data-oc-resource="tag-manager" data-oc-category="analytics"',
    ' data-oc-stores="local:_tm_*"',
    start === undefined ? "" : ` data-oc-start="${start}"`,
    "></script>",
  ].join("");
}

/** An advertising script, delayed until the load or an interaction. */
const ADS_SCRIPT = [
  '<script type="text/plain" data-src="https://ads.example.test/a.js"',
  ' data-oc-resource="ads" data-oc-category="advertising"',
  ' data-oc-start="load interaction"></script>',
].join("");

/** A measurement script declared without data-oc-start. */
const ANALYTICS_SCRIPT = [
  '<script type="text/plain" data-src="https://metrics.example.test/m.js"',
  ' data-oc-resource="analytics-script" data-oc-category="analytics"></script>',
].join("");

/** A video frame placeholder, as a legacy iframe or as a template. */
function videoFrame(element: "iframe" | "template", start: string): string {
  return [
    element === "iframe" ? "<iframe" : "<template data-oc-iframe",
    ' data-src="https://video.example.test/embed"',
    ' data-oc-resource="video" data-oc-category="analytics"',
    ` data-oc-start="${start}"></${element}>`,
  ].join("");
}

const TWO_PURPOSES: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    {
      dataCategoryIds: ["usage-event"],
      disclosure: "Shows advertising.",
      id: "advertising",
      label: "Advertising",
      operationIds: ["measure"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["thirteen-months"],
    },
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
};

/** Web Storage entries a visit left behind. */
type Stored = ReadonlyMap<string, string>;

interface PageOptions {
  /** Whether the browser sends Global Privacy Control. */
  readonly gpc?: boolean;
  readonly readyState?: DocumentReadyState;
  readonly stored?: Stored;
}

/** One tab of the site. */
async function openPage(
  markup: string,
  { gpc, readyState = "loading", stored }: PageOptions = {},
) {
  const window = new Window({ url: "https://shop.example.test/" });
  cleanups.push(() => {
    window.close();
  });
  await window.happyDOM.waitUntilComplete();
  let state: DocumentReadyState = readyState;
  Object.defineProperty(window.document, "readyState", {
    configurable: true,
    get: () => state,
  });
  if (gpc !== undefined) {
    Object.defineProperty(window.navigator, "globalPrivacyControl", {
      configurable: true,
      value: gpc,
    });
  }
  for (const [key, value] of stored ?? []) {
    window.localStorage.setItem(key, value);
  }
  window.document.body.innerHTML = `<main><h1>Shop</h1></main>${markup}`;
  const document = window.document as unknown as Document;

  const changes: OpenCookieChangeDetail[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    changes.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  });
  const reloads: string[] = [];
  vi.spyOn(window.location, "reload").mockImplementation(() => {
    reloads.push("reload");
  });

  // Every executable copy the page ever held, even one removed again.
  const inserted: string[] = [];
  const collect = (
    records: readonly { readonly addedNodes: Iterable<unknown> }[],
  ) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        const resourceId = (node as Partial<Element>).getAttribute?.(
          "data-oc-active-resource",
        );
        if (typeof resourceId === "string") inserted.push(resourceId);
      }
    }
  };
  const observer = new window.MutationObserver((records) => {
    collect(records);
  });
  observer.observe(window.document.documentElement, {
    childList: true,
    subtree: true,
  });

  const heading = document.querySelector("h1") as HTMLElement;
  const fire = (target: EventTarget, type: string, bubbles = false) => {
    target.dispatchEvent(
      new window.Event(type, { bubbles }) as unknown as Event,
    );
  };
  const finishParsing = () => {
    if (state !== "loading") return;
    state = "interactive";
    fire(document, "readystatechange");
    fire(document, "DOMContentLoaded", true);
  };

  return {
    changes,
    document,
    errors: [] as unknown[],
    /** Ends loading as a browser does: readyState "complete", then load. */
    finishLoading: () => {
      finishParsing();
      state = "complete";
      fire(document, "readystatechange");
      fire(window as unknown as EventTarget, "load");
    },
    /** Ends parsing: readyState "interactive" and DOMContentLoaded. */
    finishParsing,
    /** How many copies of the resource the page ever ran. */
    inserted: (resourceId = "tag-manager") => {
      collect(observer.takeRecords());
      return inserted.filter((id) => id === resourceId).length;
    },
    /** The visitor presses, types, touches, scrolls or moves the pointer. */
    interact: (type: Interaction, target: EventTarget = heading) => {
      const init = { bubbles: true, cancelable: true, composed: true };
      const event =
        type === "pointerdown" || type === "pointermove"
          ? new window.PointerEvent(type, init)
          : type === "keydown"
            ? new window.KeyboardEvent(type, { ...init, key: "Enter" })
            : type === "touchstart"
              ? new window.TouchEvent(type, init)
              : type === "wheel"
                ? new window.WheelEvent(type, { ...init, deltaY: 120 })
                : new window.Event(type, { bubbles: true });
      (type === "scroll" ? document : target).dispatchEvent(
        event as unknown as Event,
      );
    },
    /** The window fires load once more. */
    loadAgain: () => {
      fire(window as unknown as EventTarget, "load");
    },
    reloads,
    /** The executable copies of the script the page holds now. */
    running: (resourceId = "tag-manager") =>
      document.querySelectorAll(
        `script[data-oc-active-resource="${resourceId}"]`,
      ).length,
    window,
  };
}

type Page = Awaited<ReturnType<typeof openPage>>;

interface Started {
  readonly client: OpenCookie;
  readonly destroy: () => void;
  readonly ready: Promise<void>;
}

/** One way a site starts OpenCookie on a page. */
type Entry = (page: Page) => Started | Promise<Started>;

function bootstrap(options: BootstrapOpenCookieOptions = {}): Entry {
  return (page) =>
    bootstrapOpenCookie({
      document: page.document,
      now: () => NOW,
      onError: (error) => {
        page.errors.push(error);
      },
      ...options,
    });
}

/** The CDN drop-in, started over its tasks as auto.ts starts it. */
const dropIn: Entry = (page) => {
  let sequence = 0;
  return startAutoBootstrapInTurns(
    page.document,
    page.document.createElement("script"),
    {
      idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
      now: () => NOW,
    },
  );
};

/** A site that declares the tag manager in its static resource policy. */
const binding: Entry = (page) => {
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
    resources: [
      {
        access: "optional",
        id: "tag-manager",
        purposeIds: ["analytics"],
        serviceId: "tags",
      },
    ],
    services: [{ id: "tags" }],
  });
  if (!resources.ok) throw new Error("The test resources must be valid.");
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: policy.policy,
    policyVersion: "policy-1",
  });
  const site = createOpenCookieBrowserBinding({
    createClient: (ports) =>
      createOpenCookie({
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
          key: BINDING_KEY,
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: ports.storage,
        }),
      }),
    now: () => NOW,
  });
  const mounted = site.mount({
    document: page.document,
    onError: (error) => {
      page.errors.push(error);
    },
  });
  return {
    client: site.client,
    destroy: () => {
      mounted.destroy();
    },
    ready: mounted.ready,
  };
};

/** Starts OpenCookie on the page and waits until it is ready. */
async function start(entry: Entry, page: Page): Promise<Started> {
  const started = await entry(page);
  cleanups.push(() => {
    started.destroy();
  });
  await started.ready;
  await settle();
  return started;
}

/**
 * What an earlier visit left in Web Storage: the visitor accepted everything
 * after that page had loaded, and the tag manager kept its id.
 */
async function acceptedEarlier(entry: Entry, markup: string): Promise<Stored> {
  const page = await openPage(markup, { readyState: "complete" });
  const started = await start(entry, page);
  await started.client.acceptAll();
  await settle();
  page.window.localStorage.setItem(VENDOR_KEY, "1");
  const stored = new Map<string, string>();
  for (let index = 0; index < page.window.localStorage.length; index += 1) {
    const key = page.window.localStorage.key(index);
    if (key !== null) {
      stored.set(key, page.window.localStorage.getItem(key) ?? "");
    }
  }
  expect(
    [...stored.values()].some((value) => value.includes("accept-all")),
  ).toBe(true);
  started.destroy();
  return stored;
}

const WITHDRAWALS = [
  ["Reject all", (client: OpenCookie) => client.rejectAll()],
  [
    "a Save without analytics",
    (client: OpenCookie) => client.savePreferences([]),
  ],
] as const;

type Withdraw = (typeof WITHDRAWALS)[number][1];

/** Tests 1 and 13: a returning visitor on a page still loading. */
async function restoredBeforeTheLoad(entry: Entry): Promise<Page> {
  const markup = tagManager("load");
  const stored = await acceptedEarlier(entry, markup);
  const page = await openPage(markup, { stored });
  await start(entry, page);

  expect(page.running()).toBe(0);
  // The purpose is permitted and announced at once; only the script waits.
  expect(page.changes).toEqual([
    { permitted: ["analytics"], restored: true, revoked: [] },
  ]);
  page.finishParsing();
  await settle();
  expect(page.running()).toBe(0);

  page.finishLoading();
  await settle();
  expect(page.running()).toBe(1);
  expect(
    page.document
      .querySelector('script[data-oc-active-resource="tag-manager"]')
      ?.getAttribute("src"),
  ).toBe(TAG_MANAGER_URL);

  page.loadAgain();
  await settle();
  expect(page.running()).toBe(1);
  expect(page.inserted()).toBe(1);
  return page;
}

/** Tests 6 and 13: a choice that turns analytics off before the trigger. */
async function withdrawnBeforeTheTrigger(
  entry: Entry,
  withdraw: Withdraw,
): Promise<Page> {
  const markup = tagManager("load interaction");
  const stored = await acceptedEarlier(entry, markup);
  const page = await openPage(markup, { stored });
  const started = await start(entry, page);
  expect(page.running()).toBe(0);
  // Kept while analytics is permitted.
  expect(page.window.localStorage.getItem(VENDOR_KEY)).toBe("1");

  await withdraw(started.client);
  await settle();
  page.finishLoading();
  for (const type of INTERACTIONS) page.interact(type);
  await settle();

  expect(page.inserted()).toBe(0);
  expect(page.reloads).toEqual([]);
  expect(page.window.localStorage.getItem(VENDOR_KEY)).toBeNull();
  expect(page.changes).toEqual([
    { permitted: ["analytics"], restored: true, revoked: [] },
    { permitted: [], restored: false, revoked: ["analytics"] },
  ]);
  return page;
}

describe('a script with data-oc-start="load"', () => {
  // Test 1.
  it("waits for the page's load when the visitor's stored consent is restored before it, and starts once", async () => {
    const page = await restoredBeforeTheLoad(bootstrap());

    expect(page.errors).toEqual([]);
  });

  // Test 2.
  it("starts at once when the page has already loaded at the grant, and at the load when it has not", async () => {
    const markup = tagManager("load");
    // OpenCookie injected after the load restores the stored consent.
    const stored = await acceptedEarlier(bootstrap(), markup);
    const late = await openPage(markup, { readyState: "complete", stored });
    await start(bootstrap(), late);
    expect(late.running()).toBe(1);

    // The visitor accepts after the load.
    const after = await openPage(markup, { readyState: "complete" });
    const acceptedAfter = await start(bootstrap(), after);
    await acceptedAfter.client.acceptAll();
    await settle();
    expect(after.running()).toBe(1);

    // The visitor accepts before the load.
    const before = await openPage(markup);
    const acceptedBefore = await start(bootstrap(), before);
    await acceptedBefore.client.acceptAll();
    await settle();
    expect(before.running()).toBe(0);
    before.finishLoading();
    await settle();
    expect(before.running()).toBe(1);
    expect(before.inserted()).toBe(1);
  });
});

describe('a script with data-oc-start="interaction"', () => {
  // Test 3.
  it.each(INTERACTIONS)(
    "waits for the visitor's first %s, not the restore, the load, a pointer move or a scroll, and starts once",
    async (first) => {
      const markup = tagManager("interaction");
      const stored = await acceptedEarlier(bootstrap(), markup);
      const page = await openPage(markup, { stored });
      await start(bootstrap(), page);
      expect(page.running()).toBe(0);

      page.finishLoading();
      page.interact("pointermove");
      page.interact("scroll");
      await settle();
      expect(page.running()).toBe(0);

      page.interact(first);
      await settle();
      expect(page.running()).toBe(1);

      for (const type of INTERACTIONS) page.interact(type);
      page.loadAgain();
      await settle();
      expect(page.running()).toBe(1);
      expect(page.inserted()).toBe(1);
      expect(page.errors).toEqual([]);
    },
  );

  // Test 4.
  it.each(["pointerdown", "keydown"] as const)(
    "starts at once when the visitor's %s on Accept all came first, and waits for one after a grant made in code",
    async (press) => {
      const markup = tagManager("interaction");
      const pressed = await openPage(markup, { readyState: "complete" });
      await start(bootstrap(), pressed);
      const acceptAll = pressed.document.querySelector<HTMLButtonElement>(
        '[data-oc-action="accept-all"]',
      );
      expect(acceptAll).not.toBeNull();
      pressed.interact(press, acceptAll ?? undefined);
      acceptAll?.click();
      await settle();
      expect(pressed.running()).toBe(1);
      for (const type of INTERACTIONS) pressed.interact(type);
      await settle();
      expect(pressed.inserted()).toBe(1);

      // Nothing on this page was pressed, as when the site's own code grants.
      const unpressed = await openPage(markup, { readyState: "complete" });
      const granted = await start(bootstrap(), unpressed);
      await granted.client.acceptAll();
      await settle();
      expect(unpressed.running()).toBe(0);
      unpressed.interact(press);
      await settle();
      expect(unpressed.running()).toBe(1);
    },
  );
});

describe('a script with data-oc-start="load interaction"', () => {
  // Test 5.
  it("starts at the page's load when that comes first, and a later interaction adds nothing", async () => {
    const markup = tagManager("load interaction");
    const stored = await acceptedEarlier(bootstrap(), markup);
    const page = await openPage(markup, { stored });
    await start(bootstrap(), page);
    expect(page.running()).toBe(0);

    page.finishLoading();
    await settle();
    expect(page.running()).toBe(1);

    for (const type of INTERACTIONS) page.interact(type);
    await settle();
    expect(page.running()).toBe(1);
    expect(page.inserted()).toBe(1);
  });

  it("starts at the visitor's first interaction when that comes first, and the page's load adds nothing", async () => {
    const markup = tagManager("load interaction");
    const stored = await acceptedEarlier(bootstrap(), markup);
    const page = await openPage(markup, { stored });
    await start(bootstrap(), page);
    expect(page.running()).toBe(0);

    page.interact("keydown");
    await settle();
    expect(page.running()).toBe(1);

    page.finishLoading();
    page.loadAgain();
    await settle();
    expect(page.running()).toBe(1);
    expect(page.inserted()).toBe(1);
  });
});

describe("a delayed script and a withdrawal", () => {
  // Test 6.
  it.each(WITHDRAWALS)(
    "never runs after %s before its trigger, reloads nothing, and its storage is deleted and analytics announced revoked as today",
    async (_choice, withdraw) => {
      const page = await withdrawnBeforeTheTrigger(bootstrap(), withdraw);

      expect(page.errors).toEqual([]);
    },
  );

  // Test 7.
  it.each(WITHDRAWALS)(
    "reloads the page after %s once it has started at the load",
    async (_choice, withdraw) => {
      const markup = tagManager("load");
      const stored = await acceptedEarlier(bootstrap(), markup);
      const page = await openPage(markup, { stored });
      const started = await start(bootstrap(), page);
      expect(page.running()).toBe(0);
      page.finishLoading();
      await settle();
      expect(page.running()).toBe(1);
      expect(page.reloads).toEqual([]);

      await withdraw(started.client);
      await settle();

      expect(page.reloads).toEqual(["reload"]);
    },
  );

  // Test 8.
  it("waits again when the visitor accepts after a Reject all before the load, and starts once at the load", async () => {
    const markup = tagManager("load");
    const stored = await acceptedEarlier(bootstrap(), markup);
    const page = await openPage(markup, { stored });
    const started = await start(bootstrap(), page);
    expect(page.running()).toBe(0);

    await started.client.rejectAll();
    await settle();
    await started.client.acceptAll();
    await settle();
    expect(page.running()).toBe(0);

    page.finishLoading();
    await settle();
    expect(page.running()).toBe(1);
    page.loadAgain();
    await settle();
    expect(page.running()).toBe(1);
    expect(page.inserted()).toBe(1);
    expect(page.reloads).toEqual([]);
  });
});

describe("a malformed data-oc-start", () => {
  // Test 9.
  it.each([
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
    ["data-oc-start on an iframe", "video", videoFrame("iframe", "load")],
    [
      "data-oc-start on an iframe template",
      "video",
      videoFrame("template", "load"),
    ],
  ] as const)(
    "refuses %s and reports it, never runs it, and still runs the page's other declared script",
    async (_case, resourceId, markup) => {
      const page = await openPage(`${markup}${ANALYTICS_SCRIPT}`, {
        readyState: "complete",
      });
      const started = await start(bootstrap(), page);
      await started.client.acceptAll();
      await settle();
      page.loadAgain();
      for (const type of INTERACTIONS) page.interact(type);
      await settle();

      expect(page.errors).toHaveLength(1);
      const [refusal] = page.errors;
      expect(refusal).toBeInstanceOf(TypeError);
      expect((refusal as Error).message).toContain("data-oc-start");
      expect((refusal as Error).message).toContain(resourceId);
      expect(page.inserted(resourceId)).toBe(0);
      expect(page.running("analytics-script")).toBe(1);
    },
  );
});

describe("a script without data-oc-start", () => {
  // Test 10.
  it("starts when the visitor's stored consent is restored, before the page has loaded, as today", async () => {
    const markup = tagManager();
    const stored = await acceptedEarlier(bootstrap(), markup);
    const page = await openPage(markup, { stored });
    await start(bootstrap(), page);

    expect(page.running()).toBe(1);
    page.finishLoading();
    await settle();
    expect(page.running()).toBe(1);
    expect(page.inserted()).toBe(1);
  });
});

describe("a delayed script that must not run", () => {
  // Test 11.
  it("never runs once OpenCookie is destroyed before the load or an interaction", async () => {
    const markup = tagManager("load interaction");
    const stored = await acceptedEarlier(bootstrap(), markup);
    const page = await openPage(markup, { stored });
    const started = await start(bootstrap(), page);
    expect(page.running()).toBe(0);

    started.destroy();
    await settle();
    page.finishLoading();
    for (const type of INTERACTIONS) page.interact(type);
    await settle();

    expect(page.inserted()).toBe(0);
  });

  // Test 12.
  it("never runs for a purpose Global Privacy Control restricts, while another purpose's script waits for the load and starts", async () => {
    const markup = `${tagManager("load interaction")}${ADS_SCRIPT}`;
    const stored = await acceptedEarlier(
      bootstrap({ policyDefinition: TWO_PURPOSES }),
      markup,
    );
    const page = await openPage(markup, { gpc: true, stored });
    await start(
      bootstrap({
        globalPrivacyControl: { purposeIds: ["advertising"] },
        policyDefinition: TWO_PURPOSES,
      }),
      page,
    );
    // The signal leaves only analytics permitted.
    expect(page.changes).toEqual([
      { permitted: ["analytics"], restored: true, revoked: [] },
    ]);
    expect(page.running()).toBe(0);

    page.finishLoading();
    await settle();
    expect(page.running()).toBe(1);

    for (const type of INTERACTIONS) page.interact(type);
    page.loadAgain();
    await settle();
    expect(page.inserted("ads")).toBe(0);
    expect(page.running()).toBe(1);
  });
});

// Test 13.
describe.each([
  ["the CDN drop-in", dropIn],
  ["createOpenCookieBrowserBinding", binding],
] as const)("through %s", (_route, entry) => {
  it("a script with data-oc-start=\"load\" waits for the page's load when the visitor's stored consent is restored before it, and starts once", async () => {
    const page = await restoredBeforeTheLoad(entry);

    expect(page.errors).toEqual([]);
  });

  it.each(WITHDRAWALS)(
    'a script with data-oc-start="load interaction" never runs after %s before its trigger, reloads nothing, and its storage is deleted and analytics announced revoked as today',
    async (_choice, withdraw) => {
      const page = await withdrawnBeforeTheTrigger(entry, withdraw);

      expect(page.errors).toEqual([]);
    },
  );
});
