import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { startAutoBootstrapInTurns } from "./auto-bootstrap.js";

// Google's Consent Mode guide sets the default through this stub before any
// Google tag:
//   window.dataLayer = window.dataLayer || [];
//   function gtag(){dataLayer.push(arguments);}
// When the drop-in has a Google mode and the page has no gtag function yet,
// the drop-in defines that stub itself, queues the all-denied default through
// it and starts. A Google tag loaded later reads the queue in order, so it
// finds the default first, and a site's own snippet run later keeps the same
// queue. Without a mode the drop-in defines nothing, and a page's own gtag is
// used as before.

type Globals = { dataLayer?: unknown; gtag?: unknown };

const DENIED = {
  ad_personalization: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  analytics_storage: "denied",
};
const DEFAULT = ["consent", "default", DENIED];
const SET = ["set", "ads_data_redaction", true];
const CONFIG = ["config", "G-TEST"];
const UPDATE = ["consent", "update", { ...DENIED, ad_storage: "granted" }];
const ADS = { "data-oc-google-ad-storage-resource": "ads" };

const isArguments = (value: unknown): boolean =>
  Object.prototype.toString.call(value) === "[object Arguments]";

function globalsOf(window: Window): Globals {
  return window as unknown as Globals;
}

/** The queue as arrays, and whether each entry is an arguments object. */
function queue(window: Window) {
  const layer = globalsOf(window).dataLayer;
  if (layer === undefined) return undefined;
  const entries = layer as unknown[];
  return {
    allArguments: entries.every(isArguments),
    entries: entries.map((entry) => Array.from(entry as ArrayLike<unknown>)),
  };
}

function idGenerator(): (kind: "record" | "transition") => string {
  let sequence = 0;
  return (kind) => `${kind}-${String(++sequence)}`;
}

function page(
  attributes: Readonly<Record<string, string>>,
  setup: (window: Window) => void = () => undefined,
) {
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  const resource = document.createElement("script");
  resource.type = "text/plain";
  resource.dataset["ocCategory"] = "advertising";
  resource.dataset["ocResource"] = "ads";
  resource.dataset["src"] = "https://tracker.example.test/ads.js";
  const script = document.createElement("script");
  script.dataset["ocPurposeId"] = "advertising";
  script.dataset["ocPurposeLabel"] = "Advertising";
  script.dataset["ocPurposeDescription"] =
    "Understand which advertisements were useful.";
  for (const [name, value] of Object.entries(attributes)) {
    script.setAttribute(name, value);
  }
  document.head.append(resource, script);
  setup(window);
  const runtime = {
    idGenerator: idGenerator(),
    now: () => 1_700_000_000_000,
    storage: window.localStorage,
  };
  return { document, runtime, script, window };
}

/** As gtag.js does: read each queued gtag call in order, then each push. */
function loadGoogleTag(window: Window): unknown[][] {
  const globals = globalsOf(window);
  globals.dataLayer = globals.dataLayer || [];
  const layer = globals.dataLayer as unknown[];
  const seen: unknown[][] = [];
  const take = (entry: unknown): void => {
    if (isArguments(entry)) seen.push(Array.from(entry as ArrayLike<unknown>));
  };
  layer.forEach(take);
  const push = layer.push.bind(layer);
  layer.push = (...entries: unknown[]): number => {
    entries.forEach(take);
    return push(...entries);
  };
  return seen;
}

/** The site's own Google snippet, run after the drop-in. */
function siteSnippet(window: Window): void {
  const globals = globalsOf(window);
  globals.dataLayer = globals.dataLayer || [];
  const gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    (globals.dataLayer as unknown[]).push(arguments);
  } as (...call: unknown[]) => void;
  globals.gtag = gtag;
  gtag(...CONFIG);
}

describe("a drop-in with a Google mode on a page without gtag", () => {
  it.each(["advanced", "basic"])(
    "defines Google's stub, queues the denied default and starts (%s)",
    async (mode) => {
      const p = page({ "data-oc-google-consent-mode": mode, ...ADS });
      const started = await startAutoBootstrapInTurns(
        p.document,
        p.script,
        p.runtime,
      );
      try {
        const gtag = globalsOf(p.window).gtag;
        expect(typeof gtag).toBe("function");
        expect(queue(p.window)).toEqual({
          allArguments: true,
          entries: [DEFAULT],
        });
        (gtag as (...call: unknown[]) => void)("event", "probe");
        expect(queue(p.window)).toEqual({
          allArguments: true,
          entries: [DEFAULT, ["event", "probe"]],
        });
        await started.ready;
        expect(p.document.querySelector("[data-oc-root]")).not.toBeNull();
      } finally {
        started.destroy();
        p.window.close();
      }
    },
  );

  it("lets a Google tag loaded after it find the denied default first, then the site's own snippet", async () => {
    const p = page({ "data-oc-google-consent-mode": "advanced", ...ADS });
    const starting = startAutoBootstrapInTurns(p.document, p.script, p.runtime);
    const seen = loadGoogleTag(p.window);
    siteSnippet(p.window);
    const started = await starting;
    try {
      expect(seen).toEqual([DEFAULT, CONFIG]);
      await started.ready;
      await started.client.acceptAll();
      expect(seen).toEqual([DEFAULT, CONFIG, UPDATE]);
      expect(queue(p.window)).toEqual({
        allArguments: true,
        entries: [DEFAULT, CONFIG, UPDATE],
      });
    } finally {
      started.destroy();
      p.window.close();
    }
  });

  it("keeps a dataLayer the page already has and queues the default after its entries", async () => {
    const gtm = { event: "gtm.js", "gtm.start": 1 };
    const layer: unknown[] = [gtm];
    const p = page(
      { "data-oc-google-consent-mode": "advanced", ...ADS },
      (w) => {
        globalsOf(w).dataLayer = layer;
      },
    );
    const started = await startAutoBootstrapInTurns(
      p.document,
      p.script,
      p.runtime,
    );
    try {
      expect(globalsOf(p.window).dataLayer).toBe(layer);
      expect(layer).toHaveLength(2);
      expect(layer[0]).toBe(gtm);
      expect(isArguments(layer[1])).toBe(true);
      expect(Array.from(layer[1] as ArrayLike<unknown>)).toEqual(DEFAULT);
    } finally {
      started.destroy();
      p.window.close();
    }
  });

  it("sends ads data redaction through the stub right after the default", async () => {
    const p = page({
      "data-oc-google-ads-data-redaction": "true",
      "data-oc-google-consent-mode": "advanced",
      ...ADS,
    });
    const started = await startAutoBootstrapInTurns(
      p.document,
      p.script,
      p.runtime,
    );
    try {
      expect(queue(p.window)).toEqual({
        allArguments: true,
        entries: [DEFAULT, SET],
      });
    } finally {
      started.destroy();
      p.window.close();
    }
  });

  it.each([
    [
      "a mode other than basic or advanced",
      { "data-oc-google-consent-mode": "advance" },
      'data-oc-google-consent-mode must be either "basic" or "advanced".',
    ],
    [
      "a mapping that core refuses",
      {
        "data-oc-google-ad-storage-resource": "ads​",
        "data-oc-google-consent-mode": "advanced",
      },
      "Invalid auto consent runtime options.",
    ],
    [
      "an ads data redaction value other than true or false",
      {
        "data-oc-google-ads-data-redaction": "yes",
        "data-oc-google-consent-mode": "advanced",
      },
      'data-oc-google-ads-data-redaction must be either "true" or "false".',
    ],
  ])(
    "queues the denied default through the stub, then refuses %s",
    async (_label, attributes, error) => {
      const p = page(attributes);
      let starting: ReturnType<typeof startAutoBootstrapInTurns> | undefined;
      try {
        expect(() => {
          starting = startAutoBootstrapInTurns(p.document, p.script, p.runtime);
          return starting;
        }).toThrow(new TypeError(error));
        expect(typeof globalsOf(p.window).gtag).toBe("function");
        expect(queue(p.window)).toEqual({
          allArguments: true,
          entries: [DEFAULT],
        });
        expect(p.document.querySelector("[data-oc-root]")).toBeNull();
      } finally {
        if (starting !== undefined) {
          await starting.then(
            (started) => {
              started.destroy();
            },
            () => undefined,
          );
        }
        p.window.close();
      }
    },
  );
});

describe("a drop-in that defines no stub", () => {
  it("defines nothing without a Google mode", async () => {
    const p = page({});
    const started = await startAutoBootstrapInTurns(
      p.document,
      p.script,
      p.runtime,
    );
    try {
      expect(globalsOf(p.window).gtag).toBeUndefined();
      expect(globalsOf(p.window).dataLayer).toBeUndefined();
    } finally {
      started.destroy();
      p.window.close();
    }
  });

  it.each([
    [
      "a resource mapping without a mode",
      ADS,
      "Google resource mappings require data-oc-google-consent-mode.",
    ],
    [
      "ads data redaction without a mode",
      { "data-oc-google-ads-data-redaction": "true" },
      "Google ads data redaction requires data-oc-google-consent-mode.",
    ],
  ])("defines nothing when it refuses %s", (_label, attributes, error) => {
    const p = page(attributes);
    try {
      expect(() =>
        startAutoBootstrapInTurns(p.document, p.script, p.runtime),
      ).toThrow(new TypeError(error));
      expect(globalsOf(p.window).gtag).toBeUndefined();
      expect(globalsOf(p.window).dataLayer).toBeUndefined();
    } finally {
      p.window.close();
    }
  });

  it("uses a gtag the page already has, and keeps it", async () => {
    const calls: unknown[][] = [];
    const own = (...call: unknown[]): void => {
      calls.push(call);
    };
    const p = page(
      { "data-oc-google-consent-mode": "advanced", ...ADS },
      (w) => {
        globalsOf(w).gtag = own;
      },
    );
    const started = await startAutoBootstrapInTurns(
      p.document,
      p.script,
      p.runtime,
    );
    try {
      expect(globalsOf(p.window).gtag).toBe(own);
      expect(calls).toEqual([DEFAULT]);
    } finally {
      started.destroy();
      p.window.close();
    }
  });
});

describe("Google's stub on a page that replaces dataLayer", () => {
  it("pushes each later call onto the dataLayer the page has then, as Google's stub does", async () => {
    const p = page({ "data-oc-google-consent-mode": "advanced", ...ADS });
    const started = await startAutoBootstrapInTurns(
      p.document,
      p.script,
      p.runtime,
    );
    try {
      await started.ready;
      globalsOf(p.window).dataLayer = [];
      await started.client.acceptAll();
      expect(queue(p.window)).toEqual({
        allArguments: true,
        entries: [UPDATE],
      });
    } finally {
      started.destroy();
      p.window.close();
    }
  });
});

describe("a page whose gtag is not a function", () => {
  it("gets Google's stub in its place, and the denied default goes through it", async () => {
    const p = page(
      { "data-oc-google-consent-mode": "advanced", ...ADS },
      (w) => {
        globalsOf(w).gtag = { id: "gtag" };
      },
    );
    const started = await startAutoBootstrapInTurns(
      p.document,
      p.script,
      p.runtime,
    );
    try {
      expect(typeof globalsOf(p.window).gtag).toBe("function");
      expect(queue(p.window)).toEqual({
        allArguments: true,
        entries: [DEFAULT],
      });
    } finally {
      started.destroy();
      p.window.close();
    }
  });
});
