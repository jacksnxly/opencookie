import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startAutoBootstrapInTurns } from "./auto-bootstrap.js";

// The drop-in in a region it lists as opt-out keeps the visitor's objection
// for 366 days, so at least 12 months in any year, then asks again with the
// purpose off. With data-oc-storage="cookie" the decision cookie lives 400
// days there, the most browsers keep a cookie, so an expired objection is
// still read and asked about instead of reading as a first visit, where the
// region's default would run with no banner. Outside a listed region an
// objection and its cookie keep the consent duration (180 days by default),
// as before. The drop-in never writes a session cookie.

const DAY = 86_400_000;
const T0 = 1_700_000_000_000;
const COOKIE_KEY = "opencookie-consent";

const ANALYTICS_SCRIPT = [
  '<script type="text/plain" data-src="https://metrics.example.test/m.js"',
  ' data-oc-resource="analytics-script" data-oc-category="analytics"></script>',
].join("");

const LISTED = {
  "data-oc-gpc-purpose-id": "analytics",
  "data-oc-opt-out-regions": "US",
  "data-oc-region": "US-CA",
} as const;
const UNLISTED = { ...LISTED, "data-oc-region": "DE" } as const;
const COOKIE = { "data-oc-storage": "cookie" } as const;

type Attributes = Readonly<Record<string, string>>;
type Clock = { now: number };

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

/**
 * A browser's cookie jar on the test clock. A cookie lives until its Max-Age
 * runs out, one with Max-Age 0 or less is deleted, and one without Max-Age is
 * a session cookie, which the jar drops when the browser session ends.
 */
function cookieJar(clock: Clock) {
  const cookies = new Map<
    string,
    { readonly expires: number | undefined; readonly value: string }
  >();
  const writes: string[] = [];
  return {
    endSession: () => {
      for (const [name, cookie] of [...cookies]) {
        if (cookie.expires === undefined) cookies.delete(name);
      }
    },
    jar: {
      read: () =>
        [...cookies]
          .filter(
            ([, cookie]) =>
              cookie.expires === undefined || cookie.expires > clock.now,
          )
          .map(([name, cookie]) => `${name}=${cookie.value}`)
          .join("; "),
      write: (serializedCookie: string) => {
        writes.push(serializedCookie);
        const [pair = "", ...attributes] = serializedCookie
          .split(";")
          .map((part) => part.trim());
        const separator = pair.indexOf("=");
        const name = pair.slice(0, separator);
        const maxAge = attributes.find((attribute) =>
          attribute.toLowerCase().startsWith("max-age="),
        );
        const seconds =
          maxAge === undefined ? undefined : Number(maxAge.slice(8));
        if (seconds !== undefined && seconds <= 0) {
          cookies.delete(name);
          return;
        }
        cookies.set(name, {
          expires:
            seconds === undefined ? undefined : clock.now + seconds * 1_000,
          value: pair.slice(separator + 1),
        });
      },
    },
    writes,
  };
}

/** The origin's Web Storage, kept in memory so visits share it. */
function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    removeItem: (key: string) => {
      entries.delete(key);
    },
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
  };
}

type Persistence =
  | { readonly cookieJar: ReturnType<typeof cookieJar>["jar"] }
  | { readonly storage: ReturnType<typeof memoryStorage> };

/** One visitor's ids, unique across their visits. */
function visitor() {
  let sequence = 0;
  return (kind: string) => `${kind}-${String((sequence += 1))}`;
}

/** One page load of the drop-in at the clock's time. */
async function visit(
  clock: Clock,
  attributes: Attributes,
  persistence: Persistence,
  ids: (kind: string) => string,
) {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = ANALYTICS_SCRIPT;
  Object.defineProperty(window.navigator, "cookieEnabled", {
    configurable: true,
    value: true,
  });
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  cleanups.push(() => {
    window.close();
  });
  const document = window.document as unknown as Document;
  const script = document.createElement("script");
  for (const [name, value] of Object.entries(attributes)) {
    script.setAttribute(name, value);
  }
  const started = await startAutoBootstrapInTurns(document, script, {
    ...persistence,
    idGenerator: ids,
    now: () => clock.now,
  });
  cleanups.push(() => {
    started.destroy();
  });
  await started.ready;
  await settle();
  return {
    client: started.client,
    seen: () => ({
      active: [
        ...document.querySelectorAll<HTMLScriptElement>(
          "script[data-oc-active-resource]",
        ),
      ].map((resource) => resource.dataset["ocActiveResource"] ?? ""),
      bar: document.querySelector(".oc-bar") !== null,
      status: started.client.getSnapshot().runtime.consentEvaluation.status,
    }),
  };
}

const KEPT = { active: [], bar: false, status: "active" };
const ASKED = { active: [], bar: true, status: "expired" };

describe('Reject all in a listed opt-out region with data-oc-storage="cookie"', () => {
  it("is kept for 366 days and then asked about with the purpose off while its cookie lives", async () => {
    const clock = { now: T0 };
    const cookies = cookieJar(clock);
    const ids = visitor();
    const attributes = { ...LISTED, ...COOKIE };
    const persistence = { cookieJar: cookies.jar };

    const first = await visit(clock, attributes, persistence, ids);
    expect(first.seen()).toEqual({
      active: ["analytics-script"],
      bar: false,
      status: "first-visit",
    });
    await first.client.rejectAll();
    await settle();
    expect(first.seen().active).toEqual([]);

    for (const [at, expected] of [
      [T0 + 366 * DAY - 1, KEPT],
      [T0 + 366 * DAY, ASKED],
      [T0 + 400 * DAY - 1, ASKED],
    ] as const) {
      cookies.endSession();
      clock.now = at;
      expect((await visit(clock, attributes, persistence, ids)).seen()).toEqual(
        expected,
      );
    }
  });

  it("writes the decision cookie with a Max-Age of 400 days, never as a session cookie", async () => {
    const clock = { now: T0 };
    const cookies = cookieJar(clock);
    const first = await visit(
      clock,
      { ...LISTED, ...COOKIE },
      { cookieJar: cookies.jar },
      visitor(),
    );
    await first.client.rejectAll();
    await settle();

    const decisions = cookies.writes.filter((write) =>
      write.startsWith(`${COOKIE_KEY}=`),
    );
    expect(decisions.length).toBeGreaterThan(0);
    for (const write of decisions) {
      expect(write).toMatch(/; Max-Age=34560000(;|$)/u);
    }
  });

  it("keeps a consent duration longer than 400 days as the cookie's Max-Age", async () => {
    const clock = { now: T0 };
    const cookies = cookieJar(clock);
    const first = await visit(
      clock,
      {
        ...LISTED,
        ...COOKIE,
        "data-oc-consent-duration-ms": String(450 * DAY),
      },
      { cookieJar: cookies.jar },
      visitor(),
    );
    await first.client.rejectAll();
    await settle();

    const decisions = cookies.writes.filter((write) =>
      write.startsWith(`${COOKIE_KEY}=`),
    );
    expect(decisions.length).toBeGreaterThan(0);
    for (const write of decisions) {
      expect(write).toMatch(/; Max-Age=38880000(;|$)/u);
    }
  });
});

describe("Reject all in a listed opt-out region with localStorage", () => {
  it("is kept for 366 days and then asked about with the purpose off", async () => {
    const clock = { now: T0 };
    const persistence = { storage: memoryStorage() };
    const ids = visitor();

    const first = await visit(clock, LISTED, persistence, ids);
    await first.client.rejectAll();
    await settle();

    clock.now = T0 + 366 * DAY - 1;
    expect((await visit(clock, LISTED, persistence, ids)).seen()).toEqual(KEPT);

    clock.now = T0 + 366 * DAY;
    expect((await visit(clock, LISTED, persistence, ids)).seen()).toEqual(
      ASKED,
    );
  });
});

describe("Reject all outside a listed opt-out region", () => {
  it('keeps the consent duration and its cookie with data-oc-storage="cookie"', async () => {
    const clock = { now: T0 };
    const cookies = cookieJar(clock);
    const ids = visitor();
    const attributes = { ...UNLISTED, ...COOKIE };
    const persistence = { cookieJar: cookies.jar };

    const first = await visit(clock, attributes, persistence, ids);
    await first.client.rejectAll();
    await settle();

    const decisions = cookies.writes.filter((write) =>
      write.startsWith(`${COOKIE_KEY}=`),
    );
    expect(decisions.length).toBeGreaterThan(0);
    for (const write of decisions) {
      expect(write).toMatch(/; Max-Age=15552000(;|$)/u);
    }

    cookies.endSession();
    clock.now = T0 + 180 * DAY - 1;
    expect((await visit(clock, attributes, persistence, ids)).seen()).toEqual(
      KEPT,
    );
  });

  it("keeps the consent duration with localStorage", async () => {
    const clock = { now: T0 };
    const persistence = { storage: memoryStorage() };
    const ids = visitor();

    const first = await visit(clock, UNLISTED, persistence, ids);
    await first.client.rejectAll();
    await settle();

    clock.now = T0 + 180 * DAY;
    expect((await visit(clock, UNLISTED, persistence, ids)).seen()).toEqual(
      ASKED,
    );
  });
});
