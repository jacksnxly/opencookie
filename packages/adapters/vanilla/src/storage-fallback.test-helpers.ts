import { BroadcastChannel as NodeBroadcastChannel } from "node:worker_threads";

import type { StorageLike } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, expect, vi } from "vitest";

import { startAutoBootstrapInTurns } from "./auto-bootstrap.js";
import {
  bootstrapOpenCookie,
  type BootstrapOpenCookieOptions,
} from "./index.js";

export const STORAGE_KEY = "opencookie.consent";
export const fallbackName = (key = STORAGE_KEY, port = "") =>
  `__Host-opencookie-refusal${port}.${encodeURIComponent(key)}`;
export const FALLBACK = fallbackName();
export const HOST = "https://shop.example.test";
export const ENTRIES = ["bootstrapOpenCookie", "drop-in"] as const;
export type Entry = (typeof ENTRIES)[number];

const SCRIPT = [
  '<script type="text/plain" data-src="https://metrics.example.test/m.js"',
  ' data-oc-resource="analytics-script" data-oc-category="analytics"></script>',
].join("");

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});

interface Cookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly hostOnly: boolean;
  readonly path: string;
  readonly secure: boolean;
  readonly expires: number;
}

/** One cookie jar across origins. Web Storage belongs to one origin. */
export function site(jar: Cookie[] = []) {
  const local = new Map<string, string>();
  const origin = { url: HOST };
  const browser = {
    dropCookieWrites: false,
    full: false,
    now: 1_700_000_000_000,
    readFails: false,
    removeFails: false,
  };
  let sequence = 0;
  const storage = {
    getItem: vi.fn((key: string) => {
      if (browser.readFails)
        throw new DOMException("Storage denied", "SecurityError");
      return local.get(key) ?? null;
    }),
    removeItem: vi.fn((key: string) => {
      if (browser.removeFails)
        throw new DOMException("Storage denied", "SecurityError");
      local.delete(key);
    }),
    setItem: vi.fn((key: string, value: string) => {
      if (browser.full)
        throw new DOMException("Storage is full", "QuotaExceededError");
      local.set(key, value);
    }),
  };
  const visible = (url: URL) =>
    jar.filter(
      (cookie) =>
        cookie.expires > browser.now &&
        // Chromium also shows Secure cookies to a page on http://localhost.
        (!cookie.secure ||
          url.protocol === "https:" ||
          url.hostname === "localhost") &&
        (cookie.domain === url.hostname ||
          (!cookie.hostOnly && url.hostname.endsWith(`.${cookie.domain}`))) &&
        (cookie.path === url.pathname ||
          url.pathname.startsWith(
            cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`,
          )),
    );
  const cookies = {
    get: (name: string) =>
      visible(new URL(`${origin.url}/page`)).find(
        (cookie) => cookie.name === name,
      )?.value,
    has: (name: string) =>
      visible(new URL(`${origin.url}/page`)).some(
        (cookie) => cookie.name === name,
      ),
    set: (name: string, value: string) => {
      write(new URL(`${origin.url}/page`), `${name}=${value}; Path=/; Secure`);
    },
  };
  function write(url: URL, serialized: string): void {
    if (browser.dropCookieWrites) return;
    const [pair = "", ...attributes] = serialized
      .split(";")
      .map((part) => part.trim());
    const [name = ""] = pair.split("=", 1);
    const value = pair.slice(name.length + 1);
    const flag = (key: string) =>
      attributes
        .find((part) => part.toLowerCase().startsWith(`${key}=`))
        ?.slice(key.length + 1);
    const secure = attributes.some((part) => part.toLowerCase() === "secure");
    const declaredDomain = flag("domain")?.replace(/^\./u, "").toLowerCase();
    const domain = declaredDomain ?? url.hostname;
    const hostOnly = declaredDomain === undefined;
    const path =
      flag("path") ??
      (url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/");
    if (url.hostname !== domain && !url.hostname.endsWith(`.${domain}`)) return;
    if (secure && url.protocol !== "https:") return;
    if (
      /^__Host-/i.test(name) &&
      (!secure || !hostOnly || flag("path") !== "/")
    )
      return;
    const maxAge = flag("max-age");
    const expires =
      maxAge === undefined
        ? Date.parse(flag("expires") ?? "") || Infinity
        : browser.now + Number(maxAge) * 1_000;
    const index = jar.findIndex(
      (cookie) =>
        cookie.name === name &&
        cookie.domain === domain &&
        cookie.hostOnly === hostOnly &&
        cookie.path === path,
    );
    if (index >= 0) jar.splice(index, 1);
    if (expires > browser.now)
      jar.push({ name, value, domain, hostOnly, path, secure, expires });
  }
  const writeCookie = vi.fn(
    (serialized: string, url: URL = new URL(`${origin.url}/page`)) => {
      write(url, serialized);
    },
  );
  const readCookie = (url: URL) =>
    visible(url)
      .map(({ name, value }) => `${name}=${value}`)
      .join("; ");
  const now = () => browser.now;
  const idGenerator = (kind: string) => `${kind}-${String(++sequence)}`;

  return {
    browser,
    cookies,
    jar,
    idGenerator,
    local,
    now,
    origin,
    readCookie,
    storage,
    writeCookie,
  };
}

interface PageOptions {
  readonly broadcast?: boolean;
  readonly url?: string;
  readonly stores?: string;
}

export function openPage(
  shared: ReturnType<typeof site>,
  options: PageOptions = {},
) {
  const url = new URL(options.url ?? `${shared.origin.url}/page`);
  const window = new Window({ url: url.href });
  const document = window.document as unknown as Document;
  const nativeStorage = window.localStorage;
  window.document.body.innerHTML = SCRIPT;
  if (options.stores !== undefined) {
    document
      .querySelector("[data-oc-resource]")
      ?.setAttribute("data-oc-stores", options.stores);
  }
  Object.defineProperties(window, {
    BroadcastChannel: {
      value: options.broadcast ? NodeBroadcastChannel : undefined,
    },
    localStorage: { value: shared.storage, configurable: true },
  });
  const readCookie = vi.fn(() => shared.readCookie(url));
  Object.defineProperty(document, "cookie", {
    get: readCookie,
    set: (serialized: string) => {
      shared.writeCookie(serialized, url);
    },
  });
  const reload = vi
    .spyOn(window.location, "reload")
    .mockImplementation(() => undefined);
  const close = () => {
    window.close();
  };
  cleanups.push(close);
  return { close, document, nativeStorage, readCookie, reload, window };
}

interface StartOptions {
  readonly bootstrap?: BootstrapOpenCookieOptions;
  readonly cookie?: boolean;
  readonly durationMs?: number;
  readonly listed?: boolean;
  readonly policyVersion?: string;
  readonly storage?: StorageLike;
  readonly storageKey?: string;
}

export async function start(
  entry: Entry,
  page: ReturnType<typeof openPage>,
  shared: ReturnType<typeof site>,
  options: StartOptions = {},
) {
  const { document } = page;
  const { idGenerator, now } = shared;
  const { durationMs, listed, policyVersion, storage, storageKey } = options;
  const script = document.createElement("script");
  const started =
    entry === "bootstrapOpenCookie"
      ? bootstrapOpenCookie({
          document,
          idGenerator,
          now,
          ...(listed
            ? {
                globalPrivacyControl: { purposeIds: ["analytics"] },
                regionProfile: {
                  optOutPurposeIds: ["analytics"],
                  optOutRegions: ["US"],
                  region: "US-CA",
                },
              }
            : {}),
          ...(durationMs === undefined
            ? {}
            : { consentDurationMs: durationMs }),
          ...(policyVersion === undefined ? {} : { policyVersion }),
          ...(storage === undefined ? {} : { storage }),
          ...(storageKey === undefined ? {} : { storageKey }),
          ...options.bootstrap,
        })
      : await startAutoBootstrapInTurns(document, configureScript(), {
          idGenerator,
          now,
          ...(storage === undefined ? {} : { storage }),
        });

  function configureScript() {
    if (listed) {
      script.dataset["ocGpcPurposeId"] = "analytics";
      script.dataset["ocOptOutRegions"] = "US";
      script.dataset["ocRegion"] = "US-CA";
    }
    if (options.cookie) script.dataset["ocStorage"] = "cookie";
    if (durationMs !== undefined)
      script.dataset["ocConsentDurationMs"] = String(durationMs);
    if (policyVersion !== undefined)
      script.dataset["ocPolicyVersion"] = policyVersion;
    if (storageKey !== undefined) script.dataset["ocStorageKey"] = storageKey;
    return script;
  }

  cleanups.push(started.destroy);
  await started.ready;
  await settle();
  return started;
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

export function active(page: ReturnType<typeof openPage>) {
  return [
    ...page.document.querySelectorAll("script[data-oc-active-resource]"),
  ].map((script) => script.getAttribute("data-oc-active-resource"));
}

export async function earlierChoice(
  entry: Entry,
  choice: "acceptAll" | "rejectAll",
  options: StartOptions = {},
) {
  const shared = site();
  const page = openPage(shared);
  const started = await start(entry, page, shared, options);
  await started.client[choice]();
  const raw = shared.local.get(options.storageKey ?? STORAGE_KEY);
  expect(started.client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
  if (raw === undefined)
    throw new Error("The earlier choice must be in localStorage.");
  started.destroy();
  return raw;
}
