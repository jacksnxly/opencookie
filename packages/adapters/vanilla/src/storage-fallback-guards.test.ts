import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
} from "@opencookie-dev/core";
import { describe, expect, it } from "vitest";

import {
  active,
  earlierChoice,
  ENTRIES,
  FALLBACK,
  fallbackName,
  openPage,
  settle,
  site,
  start,
  STORAGE_KEY,
} from "./storage-fallback.test-helpers.js";

describe.each(ENTRIES)("%s storage boundaries", (entry) => {
  it("does not grant or fall back when a local write returns without saving", async () => {
    const shared = site();
    const page = openPage(shared);
    const started = await start(entry, page, shared);
    shared.storage.setItem.mockImplementation(() => undefined);

    await started.client.acceptAll();
    await settle();

    expect(shared.storage.setItem).toHaveBeenCalled();
    expect(started.client.getSnapshot().lastPersistenceStatus).not.toBe(
      "confirmed",
    );
    expect(active(page)).toEqual([]);
    expect(shared.writeCookie).not.toHaveBeenCalled();
  });

  it("keeps a failed localStorage read blocked even with a valid refusal cookie", async () => {
    const shared = site();
    shared.cookies.set(
      FALLBACK,
      encodeURIComponent(await earlierChoice(entry, "rejectAll")),
    );
    shared.browser.readFails = true;
    const page = openPage(shared);
    const started = await start(entry, page, shared, { listed: true });

    expect(started.client.getSnapshot().diagnostics).toContainEqual({
      code: "stored-consent-invalid",
      reason: "read-failed",
    });
    expect(active(page)).toEqual([]);
    expect(page.readCookie).not.toHaveBeenCalled();
  });

  it.each(["broken JSON", "a foreign policy", "a future schema"] as const)(
    "blocks %s in the fallback cookie just as in localStorage",
    async (kind) => {
      let value = "{";
      if (kind === "a foreign policy") {
        value = await earlierChoice(entry, "rejectAll", {
          policyVersion: "other-policy",
        });
      } else if (kind === "a future schema") {
        const refusal = await earlierChoice(entry, "rejectAll");
        value = refusal.replace(
          /"schemaVersion":\d+/u,
          `"schemaVersion":${String(CONSENT_RECORD_SCHEMA_VERSION + 1)}`,
        );
      }
      const local = site();
      local.local.set(STORAGE_KEY, value);
      const localPage = openPage(local);
      const localStart = await start(entry, localPage, local, { listed: true });
      expect(active(localPage)).toEqual([]);

      const fallback = site();
      fallback.cookies.set(FALLBACK, encodeURIComponent(value));
      const cookiePage = openPage(fallback);
      const cookieStart = await start(entry, cookiePage, fallback, {
        listed: true,
      });

      expect(active(cookiePage)).toEqual([]);
      expect(
        cookieStart.client.getSnapshot().runtime.consentEvaluation.status,
      ).toBe(localStart.client.getSnapshot().runtime.consentEvaluation.status);
      expect(cookieStart.client.getSnapshot().diagnostics).toEqual(
        localStart.client.getSnapshot().diagnostics,
      );
    },
  );

  it("leaves cookies alone when the site supplies its own storage", async () => {
    const shared = site();
    shared.cookies.set(FALLBACK, "site-owned");
    const ownStorage = site();
    ownStorage.browser.full = true;
    const page = openPage(shared);
    const started = await start(entry, page, shared, {
      storage: ownStorage.storage,
    });

    await started.client.acceptAll();
    await settle();

    expect(ownStorage.storage.setItem).toHaveBeenCalled();
    expect(active(page)).toEqual([]);
    ownStorage.browser.full = false;
    await started.client.retryPendingGrant();

    expect(ownStorage.local.get(STORAGE_KEY)).toContain(
      '"method":"accept-all"',
    );
    expect(shared.storage.setItem).not.toHaveBeenCalled();
    expect(shared.writeCookie).not.toHaveBeenCalled();
    expect(shared.cookies.get(FALLBACK)).toBe("site-owned");
  });

  it("keeps a custom fallback cookie when a purpose's vendor pattern matches it", async () => {
    const shared = site();
    const storageKey = "shop.choice";
    const refusalName = fallbackName(storageKey);
    const refusal = encodeURIComponent(
      await earlierChoice(entry, "rejectAll", { storageKey }),
    );
    // Another port of this host keeps its refusal in the same jar.
    const otherPort = fallbackName(storageKey, "8443");
    shared.cookies.set(otherPort, refusal);
    shared.cookies.set(refusalName, refusal);
    shared.cookies.set("shop.choice.tracker", "vendor-data");
    const page = openPage(shared, {
      stores: "analytics=cookie:_* cookie:shop.choice.*",
    });
    const started = await start(entry, page, shared, { storageKey });

    expect(shared.cookies.has("shop.choice.tracker")).toBe(false);
    expect(shared.cookies.get(refusalName)).toBe(refusal);
    started.destroy();
    expect(shared.cookies.get(refusalName)).toBe(refusal);
    expect(shared.cookies.get(otherPort)).toBe(refusal);
  });
  it.each(["grant", "JSON-escaped grant"] as const)(
    "ignores a cookie carrying a %s and lets the visitor save",
    async (kind) => {
      const shared = site();
      const grant = await earlierChoice(entry, "acceptAll");
      const value =
        kind === "JSON-escaped grant"
          ? grant.replace('"granted"', '"\\u0067ranted"')
          : grant;
      for (const name of [FALLBACK, `${STORAGE_KEY}.fallback`]) {
        shared.cookies.set(name, encodeURIComponent(value));
      }
      const page = openPage(shared);
      const started = await start(entry, page, shared);

      expect(active(page)).toEqual([]);
      expect(page.document.querySelector(".oc-bar")).not.toBeNull();
      await started.client.rejectAll();
      expect(shared.local.get(STORAGE_KEY)).toContain('"method":"reject-all"');
    },
  );

  it.each(["acceptAll", "broken"] as const)(
    "ignores a sibling's %s cookie and lets the visitor save",
    async (kind) => {
      const shared = site();
      const raw = kind === "broken" ? "{" : await earlierChoice(entry, kind);
      const sibling = openPage(site(shared.jar), {
        url: "https://sibling.example.test/page",
      });
      for (const name of [
        FALLBACK,
        FALLBACK.slice("__Host-".length),
        `${STORAGE_KEY}.fallback`,
      ]) {
        sibling.document.cookie = `${name}=${encodeURIComponent(raw)}; Secure; Domain=example.test; Path=/`;
      }
      const page = openPage(shared);
      expect(page.document.cookie).toContain(`${STORAGE_KEY}.fallback=`);
      expect(page.document.cookie).not.toContain(`${FALLBACK}=`);
      const started = await start(entry, page, shared);

      expect(active(page)).toEqual([]);
      expect(page.document.querySelector(".oc-bar")).not.toBeNull();
      await started.client.rejectAll();
      expect(shared.local.get(STORAGE_KEY)).toContain('"method":"reject-all"');
    },
  );

  it("writes no cookie during a healthy save when no refusal cookie exists", async () => {
    const shared = site();
    const started = await start(entry, openPage(shared), shared);

    await started.client.acceptAll();

    expect(shared.local.get(STORAGE_KEY)).toContain('"method":"accept-all"');
    expect(shared.writeCookie).not.toHaveBeenCalled();
  });

  it("cleans up vendor Web Storage entries ending in .fallback", async () => {
    const shared = site();
    const storageKey = "shop.choice";
    const vendorKey = `${storageKey}.fallback`;
    const page = openPage(shared, {
      stores: "local:shop.choice.* session:shop.choice.*",
    });
    // The enabled vendor can write to both media. Use the window's native
    // Storage for cleanup, which enumerates its keys.
    const native = page.nativeStorage;
    Object.defineProperty(page.window, "localStorage", { value: native });
    native.setItem(vendorKey, "local vendor data");
    page.window.sessionStorage.setItem(vendorKey, "session vendor data");
    await start(entry, page, shared, { storageKey });

    expect(native.getItem(vendorKey)).toBeNull();
    expect(page.window.sessionStorage.getItem(vendorKey)).toBeNull();
  });
});

it("leaves cookies alone when bootstrapOpenCookie receives a caller-owned decision store", async () => {
  const shared = site();
  shared.cookies.set(FALLBACK, "site-owned");
  const ownStorage = site();
  ownStorage.browser.full = true;
  const store = createLocalStorageDecisionStore({
    key: STORAGE_KEY,
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: ownStorage.storage,
  });
  const page = openPage(shared);
  const started = await start("bootstrapOpenCookie", page, shared, {
    bootstrap: { store },
  });

  await started.client.acceptAll();
  await settle();

  expect(ownStorage.storage.setItem).toHaveBeenCalled();
  expect(active(page)).toEqual([]);
  ownStorage.browser.full = false;
  await started.client.retryPendingGrant();

  expect(ownStorage.local.get(STORAGE_KEY)).toContain('"method":"accept-all"');
  expect(shared.storage.setItem).not.toHaveBeenCalled();
  expect(shared.writeCookie).not.toHaveBeenCalled();
  expect(shared.cookies.get(FALLBACK)).toBe("site-owned");
});

it("writes only the configured decision cookie in the drop-in's cookie mode", async () => {
  const shared = site();
  const storageKey = "shop-choice";
  const fallbackName = "shop-choice.fallback";
  shared.cookies.set(fallbackName, "site-owned");
  shared.browser.full = true;
  const page = openPage(shared);
  const started = await start("drop-in", page, shared, {
    cookie: true,
    storageKey,
  });

  await started.client.rejectAll();

  expect(started.client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
  expect(shared.cookies.has(storageKey)).toBe(true);
  expect(shared.cookies.get(fallbackName)).toBe("site-owned");
  expect(shared.storage.setItem).not.toHaveBeenCalled();
  expect(shared.writeCookie).toHaveBeenCalledWith(
    expect.stringMatching(/^shop-choice=/u),
    expect.any(URL),
  );
  for (const [write] of shared.writeCookie.mock.calls) {
    expect(write).toMatch(/^shop-choice=/u);
  }
});

it("keeps a fallback-shaped cookie when the site's unrelated vendor cookie is cleared", async () => {
  const shared = site();
  const refusal = encodeURIComponent(
    await earlierChoice("bootstrapOpenCookie", "rejectAll"),
  );
  shared.cookies.set(FALLBACK, refusal);
  shared.cookies.set("tracker", "vendor-data");
  const page = openPage(shared, { stores: "analytics=cookie:tracker" });

  await start("bootstrapOpenCookie", page, shared);

  expect(shared.cookies.has("tracker")).toBe(false);
  expect(shared.cookies.get(FALLBACK)).toBe(refusal);
});
