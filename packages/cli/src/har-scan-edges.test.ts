import { describe, expect, it } from "vitest";

import { scanHar } from "./index.js";

const SHOP = "https://shop.example.test/";
const TAG = "https://cdn.tracker.test/tag.js";

function har(entries: readonly unknown[], log: object = {}): string {
  return JSON.stringify({
    log: {
      browser: { name: "Chromium", version: "151" },
      entries,
      pages: [{ id: "page_1", title: "Shop" }],
      version: "1.2",
      ...log,
    },
  });
}

function entry(url: string, overrides: object = {}): object {
  return {
    pageref: "page_1",
    request: { headers: [], method: "GET", url },
    response: {
      content: { mimeType: "application/javascript" },
      cookies: [],
      status: 200,
    },
    startedDateTime: "2026-09-21T10:00:01.000Z",
    ...overrides,
  };
}

function page(
  url: string,
  headers: readonly unknown[] = [],
  cookies: readonly unknown[] = [],
): object {
  return entry(url, {
    _resourceType: "document",
    request: { headers, method: "GET", url },
    response: { content: { mimeType: "text/html" }, cookies, status: 200 },
  });
}

const NAVIGATION = [{ name: "Sec-Fetch-Dest", value: "document" }];
const FRAME = [{ name: "Sec-Fetch-Dest", value: "iframe" }];

function sources(document: string): Readonly<Record<string, string>> {
  return Object.fromEntries(
    scanHar(document).map(({ name, source }) => [name, source]),
  );
}

describe("the page a recorded resource belongs to", () => {
  it("is the page's first document, not an earlier script", () => {
    expect(sources(har([entry(TAG), page(SHOP)]))).toEqual({ [TAG]: SHOP });
  });

  it("is the page that was open, whatever loaded in between", () => {
    const second = "https://cdn.tracker.test/second.js";
    const document = har([page(SHOP, NAVIGATION), entry(TAG), entry(second)]);

    expect(sources(document)).toEqual({ [TAG]: SHOP, [second]: SHOP });
  });

  it("is the new page for a cookie that page's own response set", () => {
    const checkout = `${SHOP}checkout`;
    const document = har([
      page(SHOP, NAVIGATION, [{ name: "first" }]),
      page(checkout, NAVIGATION, [{ name: "second" }]),
    ]);

    expect(sources(document)).toEqual({ first: SHOP, second: checkout });
  });

  // A browser sends Sec-Fetch-Dest only to a trustworthy address, so a page
  // opened over plain http has none.
  it("does not become a frame when the visitor returns to it over http", () => {
    const start = "http://shop.example.test/";
    const document = har([page(`${SHOP}login`, NAVIGATION), page(start)], {
      pages: [{ id: "page_1", title: start }],
    });

    expect(scanHar(document)).toEqual([]);
  });

  it("survives a page whose address is not a web address", () => {
    const document = har([
      page("about:blank"),
      page("about:blank", NAVIGATION),
      page(SHOP),
      entry(TAG),
    ]);

    expect(sources(document)).toEqual({ [TAG]: SHOP });
  });
});

describe("the request headers of a recording", () => {
  it("name a frame only through Sec-Fetch-Dest", () => {
    const player = "https://player.video.test/embed";
    const headers = [{ name: "X-Purpose", value: "document" }, ...FRAME];
    const observations = scanHar(har([page(SHOP), page(player, headers)]));

    expect(observations.map(({ kind, name }) => [kind, name])).toEqual([
      ["iframe", player],
    ]);
  });

  it.each([
    ["a name", { value: "document" }],
    ["a value", { name: "Sec-Fetch-Dest" }],
  ])("may lack %s", (_label, header) => {
    expect(sources(har([page(SHOP, [header]), entry(TAG)]))).toEqual({
      [TAG]: SHOP,
    });
  });
});

describe("a cookie name that is not one", () => {
  const response = {
    content: { mimeType: "text/html" },
    cookies: [{ name: "has space" }, { name: "" }, { name: " " }, {}],
    status: 200,
  };
  const document = har([
    entry(SHOP, { response }),
    entry(`${SHOP}about`, { response }),
  ]);

  it("is handed back once, and a blank one not at all", () => {
    const skipped: string[] = [];
    scanHar(document, undefined, (name) => skipped.push(name));

    expect(skipped).toEqual(["has space"]);
  });

  it("does not stop a scan nobody listens to", () => {
    expect(scanHar(document)).toEqual([]);
  });
});

describe("a recording with parts missing or spelled differently", () => {
  it.each([
    "Application/JavaScript",
    "application/javascript ; charset=utf-8",
    "text/javascript;charset=utf-8",
  ])("still knows a script by the type %s", (mimeType) => {
    const response = { content: { mimeType }, cookies: [], status: 200 };

    expect(scanHar(har([entry(TAG, { response })]))[0]?.kind).toBe("script");
  });

  it("reports a request that got no response", () => {
    const document = har([page(SHOP), entry(TAG, { response: undefined })]);

    expect(scanHar(document)[0]?.kind).toBe("network-destination");
  });

  it("says a browser with a blank name is unknown", () => {
    const document = har([entry(TAG)], { browser: { name: " " } });

    expect(scanHar(document)[0]?.browser).toBe("unknown");
  });

  it("accepts the browser's name despite spaces in the recording", () => {
    const browser = { name: "Safari ", version: "26.0" };
    const document = har([entry(TAG)], { browser });

    expect(scanHar(document, "safari")[0]?.browser).toBe("Safari  26.0");
  });

  it("is told apart from a file that is not JSON", () => {
    expect(() => scanHar("{ not json")).toThrow(
      /^That file is not an HTTP Archive recording\.$/u,
    );
    expect(() => scanHar("{}")).toThrow(/it has no log\.entries\.$/u);
  });
});
