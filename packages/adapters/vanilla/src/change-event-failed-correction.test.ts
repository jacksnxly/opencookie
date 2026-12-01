import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { startAutoBootstrap } from "./auto-bootstrap.js";
import {
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// The drop-in keeps a purpose announced while a new choice that grants it is
// stored. When the choice's activation write fails, core corrects the page:
// it blocks the purpose's script and deletes what that script declares, and
// only then passes the correction to the page. The page hears it even when
// that cleanup fails, as for a cookie the script cannot delete, so the purpose
// is announced revoked and no bridge keeps its vendor running.

const NOW = 1_700_000_000_000;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

type WebStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;

// Once armed, the first write stages the choice and the second activates it;
// that one and every later write throw.
function failingActivation(storage: WebStorage) {
  let armedWrites: number | undefined;
  return {
    arm: () => {
      armedWrites = 0;
    },
    storage: {
      getItem: (key: string) => storage.getItem(key),
      removeItem: (key: string) => {
        storage.removeItem(key);
      },
      setItem: (key: string, value: string) => {
        if (armedWrites !== undefined) {
          armedWrites += 1;
          if (armedWrites >= 2) throw new Error("Storage write unavailable.");
        }
        storage.setItem(key, value);
      },
    },
  };
}

// happy-dom's own jar keeps an emptied cookie on Max-Age=0, so it cannot show
// a cookie being deleted. This jar holds the cookie the vendor wrote: a write
// with Max-Age=0 deletes a cookie, and a stuck jar ignores every write, like
// a cookie script cannot reach.
function installVendorCookie(window: Window, stuck: boolean) {
  const jar = new Map([["an_1", "1"]]);
  Object.defineProperty(window.document, "cookie", {
    configurable: true,
    get: () => [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    set: (source: string) => {
      if (stuck) return;
      const [pair = "", ...attributes] = source
        .split(";")
        .map((part) => part.trim());
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      if (attributes.some((part) => part.toLowerCase() === "max-age=0")) {
        jar.delete(name);
      } else {
        jar.set(name, pair.slice(separator + 1));
      }
    },
  });
}

// A drop-in page whose blocked analytics script declares the cookies it
// writes. The visitor accepts all, and the script writes `an_1`. Past that
// decision's expiry, as after the device slept, the visitor accepts all again
// and the activation write throws, so the grant that keeps the purpose is
// corrected. The drop-in's policy has one purpose, so only a decision that
// has expired starts a grant that keeps it.
async function correctKeptPurpose(cookie: "deletable" | "undeletable") {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML =
    '<main></main><script type="text/plain" data-src="https://tracker.example.test/t.js" data-oc-resource="tracker" data-oc-category="analytics" data-oc-stores="cookie:an_*"></script>';
  const document = window.document as unknown as Document;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  // The page reports the cookie it cannot delete; that report is expected.
  const consoleError = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  const localStorage = (window as unknown as { localStorage: Storage })
    .localStorage;
  const writes = failingActivation(localStorage);
  let elapsed = 0;
  const beforeArming: OpenCookieChangeDetail[] = [];
  const hearBeforeArming = (event: Event) => {
    beforeArming.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  };
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, hearBeforeArming);
  const script = document.createElement("script");
  script.dataset["ocConsentDurationMs"] = "60000";
  document.head.append(script);
  const started = startAutoBootstrap(document, script, {
    now: () => NOW + elapsed,
    storage: writes.storage,
  });
  await started.ready;
  await settle();
  await started.client.acceptAll();
  await settle();
  document.removeEventListener(OPENCOOKIE_CHANGE_EVENT, hearBeforeArming);
  installVendorCookie(window, cookie === "undeletable");
  const cookieBeforeArming = document.cookie;
  elapsed = 61_000;
  writes.arm();
  const events: OpenCookieChangeDetail[] = [];
  const pendingAtDispatch: boolean[] = [];
  const cookieAtDispatch: string[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
    pendingAtDispatch.push(
      started.client.getSnapshot().pendingGrant !== undefined,
    );
    cookieAtDispatch.push(document.cookie);
  });

  const result = await started.client.acceptAll();
  for (let turn = 0; turn < 5; turn += 1) await settle();

  const outcome = {
    codes:
      "diagnostics" in result
        ? (result.diagnostics ?? []).map(({ code }) => code)
        : [],
    outcome: result.outcome,
  };
  const permitted = started.client.getSnapshot().runtime.permittedPurposeIds;
  await started.destroyAndWait().catch(() => undefined);
  consoleError.mockRestore();
  window.close();
  return {
    beforeArming,
    cookieAtDispatch,
    cookieBeforeArming,
    events,
    outcome,
    pendingAtDispatch,
    permitted,
  };
}

describe("a kept purpose whose correction cannot delete its storage", () => {
  it("is announced revoked through the CDN drop-in", async () => {
    const run = await correctKeptPurpose("undeletable");

    expect(run.events).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
    ]);
    // The correction announces it while the grant is pending; a refresh of
    // the expired decision would announce it with no grant pending.
    expect(run.pendingAtDispatch).toEqual([true]);
    // The premise: the purpose was announced, and the correction's own
    // cleanup failed on the cookie it could not delete.
    expect(run.beforeArming.at(-1)?.permitted).toEqual(["analytics"]);
    expect(run.cookieAtDispatch).toEqual(["an_1=1"]);
    expect(run.outcome).toEqual({
      codes: [
        "grant-activation-unconfirmed",
        "grant-corrective-reconcile-failed",
      ],
      outcome: "pending",
    });
    expect(run.permitted).toEqual([]);
  });

  it("is announced revoked after its storage is deleted, when the cleanup succeeds", async () => {
    const run = await correctKeptPurpose("deletable");

    expect(run.events).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
    ]);
    expect(run.pendingAtDispatch).toEqual([true]);
    expect(run.beforeArming.at(-1)?.permitted).toEqual(["analytics"]);
    // The vendor's cookie was there, and is gone before the change is heard.
    expect(run.cookieBeforeArming).toBe("an_1=1");
    expect(run.cookieAtDispatch).toEqual([""]);
    expect(run.outcome).toEqual({
      codes: ["grant-activation-unconfirmed"],
      outcome: "pending",
    });
    expect(run.permitted).toEqual([]);
  });
});
