import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startAutoBootstrapInTurns } from "./auto-bootstrap.js";
import type { VanillaBrowserRuntime } from "./browser-runtime.js";

// The drop-in under a region profile (owner's rule, 2026-12-01). The site's
// server writes the visitor's region into data-oc-region and names its
// opt-out regions in data-oc-opt-out-regions; the drop-in's opt-out purpose
// is its single configured purpose. Core decides the default. A malformed
// opt-out list fails as the drop-in's other bad attributes fail. A region that
// is missing, empty, malformed or not listed is an unknown region, so the page
// is today's (invariant 1): a server that cannot place a visitor may leave the
// region out or empty.
//
// The list syntax follows the drop-in's existing list attributes,
// data-oc-category and data-oc-stores: tokens separated by whitespace.

const NOW = 1_700_000_000_000;
const STORAGE_KEY = "opencookie.consent";

const ANALYTICS_SCRIPT = [
  '<script type="text/plain" data-src="https://metrics.example.test/m.js"',
  ' data-oc-resource="analytics-script" data-oc-category="analytics"></script>',
].join("");

const LISTED = {
  "data-oc-gpc-purpose-id": "analytics",
  "data-oc-opt-out-regions": "US",
  "data-oc-region": "US-CA",
} as const;

type Attributes = Readonly<Record<string, string>>;

const settle = async (turns = 3) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

/** The origin's Web Storage, kept in memory so pages of one visit share it. */
function memoryStorage() {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    removeItem: (key: string) => {
      entries.delete(key);
    },
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
  };
  return { entries, storage };
}

type Memory = ReturnType<typeof memoryStorage>;

/** A page whose browser sends Global Privacy Control when `gpc` is true. */
function openPage(markup = ANALYTICS_SCRIPT, gpc?: boolean) {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = markup;
  if (gpc !== undefined) {
    Object.defineProperty(window.navigator, "globalPrivacyControl", {
      configurable: true,
      value: gpc,
    });
  }
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  cleanups.push(() => {
    window.close();
  });
  return { document: window.document as unknown as Document, window };
}

type Page = ReturnType<typeof openPage>;

/** The drop-in's own script tag, carrying the attributes. */
function dropInScript(page: Page, attributes: Attributes): HTMLScriptElement {
  const script = page.document.createElement("script");
  for (const [name, value] of Object.entries(attributes)) {
    script.setAttribute(name, value);
  }
  return script;
}

/** Starts the drop-in as auto.ts does, over its tasks. */
function startDropIn(
  page: Page,
  attributes: Attributes,
  memory: Memory,
): Promise<VanillaBrowserRuntime> {
  let sequence = 0;
  return startAutoBootstrapInTurns(
    page.document,
    dropInScript(page, attributes),
    {
      idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
      now: () => NOW,
      storage: memory.storage,
    },
  );
}

/** The declared resources this page runs now. */
function active(page: Page): string[] {
  return [
    ...page.document.querySelectorAll<HTMLScriptElement>(
      "script[data-oc-active-resource]",
    ),
  ]
    .map((script) => script.dataset["ocActiveResource"] ?? "")
    .sort();
}

/** What the visitor sees once the drop-in is ready. */
async function shown(
  page: Page,
  attributes: Attributes,
  memory = memoryStorage(),
) {
  const started = await startDropIn(page, attributes, memory);
  cleanups.push(() => {
    started.destroy();
  });
  await started.ready;
  await settle();
  return {
    access: Object.fromEntries(
      started.client
        .getSnapshot()
        .runtime.effectiveAccess.resources.map((resource) => [
          resource.resourceId,
          resource.access === "allowed"
            ? `allowed:${resource.basis}`
            : "blocked",
        ]),
    ),
    active: active(page),
    bar: page.document.querySelector(".oc-bar") !== null,
    launcher: page.document.querySelector('[data-oc-action="open"]') !== null,
    stored: memory.entries.has(STORAGE_KEY),
  };
}

/** How the drop-in fails for the attributes, once its tasks have run. */
async function failure(attributes: Attributes) {
  const page = openPage();
  const memory = memoryStorage();
  let thrown: unknown;
  try {
    const started = await startDropIn(page, attributes, memory);
    cleanups.push(() => {
      started.destroy();
    });
    await started.ready;
  } catch (error) {
    thrown = error;
  }
  await settle();
  return {
    active: active(page),
    refused: thrown instanceof TypeError,
    root: page.document.querySelector("[data-oc-root]") !== null,
    stored: memory.entries.size > 0,
    style: page.document.querySelector("style[data-opencookie]") !== null,
  };
}

const REFUSED = {
  active: [],
  refused: true,
  root: false,
  stored: false,
  style: false,
};

describe("the drop-in with data-oc-region and data-oc-opt-out-regions", () => {
  // Behaviour 10.
  it('runs the configured purpose without a prompt for data-oc-region="US-CA" and data-oc-opt-out-regions="US" on an empty store', async () => {
    const page = openPage();

    expect(await shown(page, LISTED)).toEqual({
      access: { "analytics-script": "allowed:opt-out-region" },
      active: ["analytics-script"],
      bar: false,
      launcher: true,
      stored: false,
    });
  });

  it("reads data-oc-opt-out-regions as whitespace-separated tokens, as data-oc-category and data-oc-stores are read", async () => {
    const page = openPage();

    const result = await shown(page, {
      "data-oc-gpc-purpose-id": "analytics",
      "data-oc-opt-out-regions": "  CA\n US\t",
      "data-oc-region": "US-NY",
    });

    expect(result.active).toEqual(["analytics-script"]);
    expect(result.bar).toBe(false);
  });

  it.each([
    ['a token that is not ISO 3166 ("USA")', "USA"],
    ['a comma-separated list ("US,CA")', "US,CA"],
    ['a region listed twice ("US US")', "US US"],
  ] as const)(
    "fails like the drop-in's other bad attributes for %s, and nothing optional runs",
    async (_case, optOutRegions) => {
      const badLocale = await failure({ "data-oc-locale": "fr" });
      expect(badLocale).toEqual(REFUSED);

      expect(
        await failure({ ...LISTED, "data-oc-opt-out-regions": optOutRegions }),
      ).toEqual(badLocale);
    },
  );

  it("refuses an opt-out region list without data-oc-gpc-purpose-id", async () => {
    const withoutGpc = {
      "data-oc-opt-out-regions": "US",
      "data-oc-region": "US-CA",
    } as const;
    const refused = await failure(withoutGpc);

    expect(refused).toEqual(REFUSED);
    const page = openPage();
    let thrown: unknown;
    try {
      const started = await startDropIn(page, withoutGpc, memoryStorage());
      cleanups.push(() => {
        started.destroy();
      });
      await started.ready;
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toEqual(
      new TypeError("data-oc-opt-out-regions requires data-oc-gpc-purpose-id."),
    );
  });

  it.each([
    ["no region attributes", {}],
    [
      // A region alone names no opt-out region, so there is no profile.
      'data-oc-region="US-CA" without data-oc-opt-out-regions',
      { "data-oc-region": "US-CA" },
    ],
    [
      'data-oc-opt-out-regions="US" without data-oc-region',
      {
        "data-oc-gpc-purpose-id": "analytics",
        "data-oc-opt-out-regions": "US",
      },
    ],
    ["an empty data-oc-region", { ...LISTED, "data-oc-region": "" }],
    [
      'a data-oc-region that is not a region code ("USA")',
      { ...LISTED, "data-oc-region": "USA" },
    ],
    [
      'a region the list does not name ("CA")',
      { ...LISTED, "data-oc-region": "CA" },
    ],
  ] as const)(
    "keeps today's page, which prompts and runs nothing, for %s",
    async (_case, attributes) => {
      const today = await shown(openPage(), {});
      expect(today).toEqual({
        access: { "analytics-script": "blocked" },
        active: [],
        bar: true,
        launcher: false,
        stored: false,
      });

      expect(await shown(openPage(), attributes)).toEqual(today);
    },
  );

  it("keeps today's page for a reject-all stored in a listed region", async () => {
    const memory = memoryStorage();
    const first = await startDropIn(openPage(), {}, memory);
    cleanups.push(() => {
      first.destroy();
    });
    await first.ready;
    await first.client.rejectAll();
    await settle();
    expect(memory.entries.has(STORAGE_KEY)).toBe(true);
    first.destroy();
    const stored = new Map(memory.entries);
    const withStored = () => {
      const copy = memoryStorage();
      for (const [key, value] of stored) copy.entries.set(key, value);
      return copy;
    };

    const today = await shown(openPage(), {}, withStored());
    const listed = await shown(openPage(), LISTED, withStored());

    expect(listed).toEqual(today);
    expect(listed).toMatchObject({ active: [], bar: false });
  });

  it("lets the default run the single purpose data-oc-purpose-id configures", async () => {
    const page = openPage(
      [
        '<script type="text/plain" data-src="https://metrics.example.test/m.js"',
        ' data-oc-resource="measurement-script" data-oc-category="measurement"></script>',
      ].join(""),
    );

    const result = await shown(page, {
      ...LISTED,
      "data-oc-gpc-purpose-id": "measurement",
      "data-oc-purpose-id": "measurement",
    });

    expect(result.active).toEqual(["measurement-script"]);
    expect(result.access).toEqual({
      "measurement-script": "allowed:opt-out-region",
    });
  });

  it("keeps the configured purpose blocked while the browser sends Global Privacy Control for it, and runs it while it does not", async () => {
    const attributes = { ...LISTED, "data-oc-gpc-purpose-id": "analytics" };

    const withoutSignal = await shown(
      openPage(ANALYTICS_SCRIPT, false),
      attributes,
    );
    const withSignal = await shown(
      openPage(ANALYTICS_SCRIPT, true),
      attributes,
    );

    expect(withoutSignal.active).toEqual(["analytics-script"]);
    expect(withSignal.active).toEqual([]);
    expect(withSignal.access).toEqual({ "analytics-script": "blocked" });
    expect(withSignal.stored).toBe(false);
  });

  it("does not apply the default when the browser blocks localStorage", async () => {
    const page = openPage();
    Object.defineProperty(page.window, "localStorage", {
      configurable: true,
      get: () => {
        throw new page.window.DOMException(
          "Storage is blocked.",
          "SecurityError",
        );
      },
    });
    let sequence = 0;
    const started = await startAutoBootstrapInTurns(
      page.document,
      dropInScript(page, LISTED),
      {
        idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
        now: () => NOW,
      },
    );
    cleanups.push(() => {
      started.destroy();
    });
    await started.ready;
    await settle();

    expect(active(page)).toEqual([]);
    expect(
      started.client
        .getSnapshot()
        .runtime.effectiveAccess.resources.map((resource) =>
          resource.access === "allowed" ? resource.basis : "blocked",
        ),
    ).not.toContain("opt-out-region");
    expect(page.document.querySelector(".oc-bar")).not.toBeNull();
  });
  /** A browser that ignores cookies: reads are empty, writes are dropped. */
  function ignoreCookies(page: Page): string[] {
    const writes: string[] = [];
    Object.defineProperty(page.window.navigator, "cookieEnabled", {
      configurable: true,
      value: false,
    });
    Object.defineProperty(page.document, "cookie", {
      configurable: true,
      get: () => "",
      set: (value: string) => {
        writes.push(value);
      },
    });
    return writes;
  }

  async function startCookieDropIn(page: Page, attributes: Attributes) {
    let sequence = 0;
    const started = await startAutoBootstrapInTurns(
      page.document,
      dropInScript(page, { ...attributes, "data-oc-storage": "cookie" }),
      {
        idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
        now: () => NOW,
      },
    );
    cleanups.push(() => {
      started.destroy();
    });
    await started.ready;
    await settle();
    return started;
  }

  const bases = (started: Awaited<ReturnType<typeof startCookieDropIn>>) =>
    started.client
      .getSnapshot()
      .runtime.effectiveAccess.resources.map((resource) =>
        resource.access === "allowed" ? resource.basis : "blocked",
      );

  it('does not apply the default when the browser ignores cookies with data-oc-storage="cookie"', async () => {
    const page = openPage();
    ignoreCookies(page);

    const started = await startCookieDropIn(page, LISTED);

    expect(active(page)).toEqual([]);
    expect(bases(started)).not.toContain("opt-out-region");
    expect(page.document.querySelector(".oc-bar")).not.toBeNull();
    expect(started.client.getSnapshot()).toMatchObject({
      diagnostics: [{ code: "stored-consent-invalid", reason: "read-failed" }],
    });
  });

  it('applies the default with data-oc-storage="cookie" when the browser keeps cookies', async () => {
    const page = openPage();
    Object.defineProperty(page.window.navigator, "cookieEnabled", {
      configurable: true,
      value: true,
    });
    const writes: string[] = [];
    let owner: object | null = page.document;
    let jar: PropertyDescriptor | undefined;
    while (owner !== null && jar === undefined) {
      jar = Object.getOwnPropertyDescriptor(owner, "cookie");
      owner = Object.getPrototypeOf(owner) as object | null;
    }
    const native = jar as
      | {
          get?: (this: Document) => string;
          set?: (this: Document, value: string) => void;
        }
      | undefined;
    const nativeGet = native?.get;
    const nativeSet = native?.set;
    expect(nativeGet).toBeDefined();
    expect(nativeSet).toBeDefined();
    if (nativeGet !== undefined && nativeSet !== undefined) {
      Object.defineProperty(page.document, "cookie", {
        configurable: true,
        get: () => nativeGet.call(page.document),
        set(value: string) {
          writes.push(value);
          nativeSet.call(page.document, value);
        },
      });
    }

    const started = await startCookieDropIn(page, LISTED);

    expect(active(page)).toEqual(["analytics-script"]);
    expect(bases(started)).toContain("opt-out-region");
    expect(page.document.querySelector(".oc-bar")).toBeNull();
    expect(writes).toEqual([]);
  });

  it("reports a failed read without a profile when the browser ignores cookies", async () => {
    const page = openPage();
    ignoreCookies(page);

    const started = await startCookieDropIn(page, {});

    expect(started.client.getSnapshot()).toMatchObject({
      diagnostics: [{ code: "stored-consent-invalid", reason: "read-failed" }],
      readiness: "invalid",
    });
    expect(active(page)).toEqual([]);
    expect(page.document.querySelector(".oc-bar")).not.toBeNull();
  });
});
