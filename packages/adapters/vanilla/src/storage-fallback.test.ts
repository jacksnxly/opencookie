import type { PolicyDefinition } from "@opencookie-dev/core";
import { describe, expect, it, vi } from "vitest";

import { defaultBrowserStorage } from "./product-composition.js";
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

describe.each(ENTRIES)("%s with default browser storage", (entry) => {
  it.each([
    [STORAGE_KEY, FALLBACK],
    ["shop consent", "__Host-opencookie-refusal.shop%20consent"],
  ] as const)(
    "writes the same record as a host-only fallback cookie for %s before removing the old local copy",
    async (storageKey, cookieName) => {
      const shared = site();
      shared.local.set(
        storageKey,
        await earlierChoice(entry, "acceptAll", { storageKey }),
      );
      const page = openPage(shared);
      const started = await start(entry, page, shared, { storageKey });
      shared.storage.setItem.mockClear();
      shared.storage.removeItem.mockClear();
      shared.browser.full = true;

      await started.client.rejectAll();

      const raw = shared.storage.setItem.mock.calls[0]?.[1];
      expect(raw).toBeDefined();
      const cookieWrite = shared.writeCookie.mock.calls.findIndex(
        ([write]) =>
          write.startsWith(`${cookieName}=`) &&
          !write.startsWith(`${cookieName}=;`),
      );
      const [pair, ...attributes] =
        shared.writeCookie.mock.calls[cookieWrite]?.[0].split(/;\s*/u) ?? [];
      expect(pair).toBe(`${cookieName}=${encodeURIComponent(raw ?? "")}`);
      const flags = attributes.map((attribute) =>
        attribute.trim().toLowerCase(),
      );
      expect(flags).toEqual(
        expect.arrayContaining(["max-age=34560000", "path=/", "samesite=lax"]),
      );
      expect(flags.some((flag) => flag.startsWith("domain="))).toBe(false);
      expect(flags).toContain("secure");
      expect(
        shared.writeCookie.mock.invocationCallOrder[cookieWrite],
      ).toBeLessThan(
        shared.storage.removeItem.mock.invocationCallOrder[0] ?? 0,
      );
      expect(shared.local.has(storageKey)).toBe(false);
      expect(started.client.getSnapshot().lastPersistenceStatus).toBe(
        "confirmed",
      );
    },
  );

  it("uses a local acceptance ahead of a cookie refusal", async () => {
    const shared = site();
    const page = openPage(shared);
    shared.cookies.set(
      FALLBACK,
      encodeURIComponent(await earlierChoice(entry, "rejectAll")),
    );
    shared.local.set(STORAGE_KEY, await earlierChoice(entry, "acceptAll"));
    const started = await start(entry, page, shared);

    expect(started.client.getSnapshot().record?.method).toBe("accept-all");
    expect(active(page)).toEqual(["analytics-script"]);
  });

  it("keeps Reject all in effect on the next listed-region page", async () => {
    const shared = site();
    const first = openPage(shared);
    const started = await start(entry, first, shared, { listed: true });
    expect(active(first)).toEqual(["analytics-script"]);
    shared.browser.full = true;

    first.document
      .querySelector<HTMLButtonElement>('[data-oc-action="open"]')
      ?.click();
    await settle();
    const reject = first.document.querySelector<HTMLButtonElement>(
      'dialog [data-oc-action="reject-all"]',
    );
    expect(reject).not.toBeNull();
    reject?.click();
    await vi.waitFor(() => {
      expect(started.client.getSnapshot().record?.method).toBe("reject-all");
      expect(["confirmed", "failed"]).toContain(
        started.client.getSnapshot().lastPersistenceStatus,
      );
    });
    await settle();
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    started.destroy();
    first.close();

    const next = openPage(shared);
    const restored = await start(entry, next, shared, { listed: true });

    expect(active(next)).toEqual([]);
    expect(restored.client.getSnapshot().record?.method).toBe("reject-all");
    expect(next.document.querySelector(".oc-bar")).toBeNull();
  });

  it.each([false, true])(
    "fails a quota-limited acceptance and leaves any cookie refusal alone (refusal present: %s)",
    async (withRefusal) => {
      const shared = site();
      const previous = withRefusal
        ? encodeURIComponent(await earlierChoice(entry, "rejectAll"))
        : undefined;
      if (previous !== undefined) shared.cookies.set(FALLBACK, previous);
      const first = openPage(shared);
      const started = await start(entry, first, shared);
      shared.browser.full = true;

      await started.client.acceptAll();
      await settle();

      expect(shared.writeCookie).not.toHaveBeenCalled();
      expect(shared.local.has(STORAGE_KEY)).toBe(false);
      expect(shared.cookies.get(FALLBACK)).toBe(previous);
      expect(active(first)).toEqual([]);
      expect(
        first.document.querySelector('[role="alert"]')?.textContent,
      ).toMatch(/could not save/u);
      started.destroy();
      first.close();

      const next = openPage(shared);
      const restored = await start(entry, next, shared);
      expect(active(next)).toEqual([]);
      if (withRefusal)
        expect(restored.client.getSnapshot().record?.method).toBe("reject-all");
      else expect(next.document.querySelector(".oc-bar")).not.toBeNull();
    },
  );

  it("writes no cookie and shows the save notice on HTTP", async () => {
    const shared = site();
    shared.cookies.set(
      FALLBACK,
      encodeURIComponent(await earlierChoice(entry, "rejectAll")),
    );
    const page = openPage(shared, { url: "http://shop.example.test/page" });
    const started = await start(entry, page, shared);
    expect(page.document.querySelector(".oc-bar")).not.toBeNull();
    shared.browser.full = true;

    await started.client.rejectAll();
    await settle();

    expect(shared.writeCookie).not.toHaveBeenCalled();
    expect(page.document.querySelector('[role="alert"]')?.textContent).toMatch(
      /could not save/u,
    );
  });

  it("keeps a second tab's withdrawal during a successful local write", async () => {
    const shared = site();
    const first = defaultBrowserStorage(openPage(shared).document);
    const second = defaultBrowserStorage(openPage(shared).document);
    const grant = await earlierChoice(entry, "acceptAll");
    const withdrawn = site();
    withdrawn.local.set(STORAGE_KEY, grant);
    const tab = await start(entry, openPage(withdrawn), withdrawn);
    await tab.client.withdrawConsent();
    const refusal = withdrawn.local.get(STORAGE_KEY) ?? "";
    expect(refusal).toContain('"withdrawal"');
    first.getItem(STORAGE_KEY);
    shared.storage.setItem.mockImplementationOnce((key, value) => {
      shared.local.set(key, value);
      shared.storage.getItem.mockImplementationOnce(() => {
        shared.browser.full = true;
        second.getItem(key);
        second.setItem(key, refusal);
        expect(second.getItem(key)).toBe(refusal);
        return value;
      });
    });
    first.setItem(STORAGE_KEY, grant);
    // With no cleanup read the other tab runs on the store's readback.
    first.getItem(STORAGE_KEY);
    const next = openPage(shared);
    const restored = await start(entry, next, shared, { listed: true });
    expect(active(next)).toEqual([]);
    expect(restored.client.getSnapshot().record?.method).toBe("withdrawal");
  });

  it("prefers a later local grant until the browser drops local storage", async () => {
    const shared = site();
    const started = await start(entry, openPage(shared), shared);
    shared.browser.full = true;
    await started.client.rejectAll();
    shared.browser.full = false;
    await started.client.acceptAll();
    started.destroy();
    expect(shared.cookies.has(FALLBACK)).toBe(true);
    const next = openPage(shared);
    const restored = await start(entry, next, shared);
    expect(active(next)).toEqual(["analytics-script"]);
    restored.destroy();
    shared.local.clear();
    const last = openPage(shared);
    const fallback = await start(entry, last, shared, { listed: true });
    expect(active(last)).toEqual([]);
    expect(fallback.client.getSnapshot().record?.method).toBe("reject-all");
  });

  it.each(["https", "http"])("uses a lone surrogate key on %s", (protocol) => {
    const shared = site();
    shared.origin.url = protocol + "://shop.example.test";
    const storageKey = "key\ud800";
    const storage = defaultBrowserStorage(openPage(shared).document);
    expect(storage.getItem(storageKey)).toBeNull();
    storage.setItem(storageKey, "local");
    expect(shared.local.get(storageKey)).toBe("local");
    storage.removeItem(storageKey);
    expect(storage.getItem(storageKey)).toBeNull();
    shared.browser.full = true;
    expect(() => {
      storage.setItem(storageKey, "{}");
    }).toThrow("Storage is full");
    expect(shared.writeCookie).not.toHaveBeenCalled();
  });

  it("blocks every envelope the store writes during acceptance", async () => {
    const shared = site();
    const started = await start(entry, openPage(shared), shared);
    await started.client.acceptAll();
    const writes = shared.storage.setItem.mock.calls.map(([, raw]) => raw);
    expect(writes.some((raw) => raw.includes('"pendingGrant":'))).toBe(true);
    for (const raw of writes) {
      const other = site();
      other.browser.full = true;
      other.cookies.set(FALLBACK, encodeURIComponent(raw));
      const storage = defaultBrowserStorage(openPage(other).document);
      expect(storage.getItem(STORAGE_KEY)).toBeNull();
      expect(() => {
        storage.setItem(STORAGE_KEY, raw);
      }).toThrow("Storage is full");
      expect(other.writeCookie).not.toHaveBeenCalled();
    }
  });

  it("persists a refusal with granted as the policy version", async () => {
    const shared = site();
    const options = { policyVersion: "granted" };
    const started = await start(entry, openPage(shared), shared, options);
    shared.browser.full = true;
    await started.client.rejectAll();
    expect(started.client.getSnapshot().lastPersistenceStatus).toBe(
      "confirmed",
    );
    started.destroy();
    const restored = await start(entry, openPage(shared), shared, options);
    expect(restored.client.getSnapshot().record?.method).toBe("reject-all");
  });

  it("keeps a fallback refusal when a withdrawal is saved to localStorage", async () => {
    const shared = site();
    const grant = await earlierChoice(entry, "acceptAll");
    shared.local.set(STORAGE_KEY, grant);
    const page = openPage(shared);
    const started = await start(entry, page, shared);
    expect(active(page)).toEqual(["analytics-script"]);
    shared.cookies.set(
      FALLBACK,
      encodeURIComponent(await earlierChoice(entry, "rejectAll")),
    );

    await started.client.withdrawConsent();

    expect(shared.local.get(STORAGE_KEY)).toContain('"method":"withdrawal"');
    expect(shared.cookies.has(FALLBACK)).toBe(true);
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
  });

  it("clears both copies when the stored grant expires", async () => {
    const shared = site();
    const durationMs = 10_000;
    const grant = await earlierChoice(entry, "acceptAll", { durationMs });
    shared.local.set(STORAGE_KEY, grant);
    const page = openPage(shared);
    const started = await start(entry, page, shared, { durationMs });
    expect(active(page)).toEqual(["analytics-script"]);
    shared.cookies.set(
      FALLBACK,
      encodeURIComponent(await earlierChoice(entry, "rejectAll")),
    );

    shared.browser.now += 2 * durationMs;
    await started.client.refresh();
    await settle();

    expect(shared.local.has(STORAGE_KEY)).toBe(false);
    expect(shared.cookies.has(FALLBACK)).toBe(false);
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
  });

  it("shows a failed-save notice and enables nothing when the browser drops the cookie write", async () => {
    const shared = site();
    const page = openPage(shared);
    const started = await start(entry, page, shared);
    shared.browser.full = true;
    shared.browser.dropCookieWrites = true;

    await started.client.rejectAll();
    await settle();

    expect(page.document.querySelector('[role="alert"]')?.textContent).toMatch(
      /could not save/u,
    );
    expect(active(page)).toEqual([]);
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(shared.local.has(STORAGE_KEY)).toBe(false);
    expect(shared.cookies.has(FALLBACK)).toBe(false);
    expect(shared.writeCookie).toHaveBeenCalledWith(
      expect.stringContaining(`${FALLBACK}=`),
      expect.any(URL),
    );
  });

  it("keeps a refusal cookie without reporting a save if the old local copy cannot be removed", async () => {
    const shared = site();
    const grant = await earlierChoice(entry, "acceptAll");
    shared.local.set(STORAGE_KEY, grant);
    const page = openPage(shared);
    const started = await start(entry, page, shared);
    shared.cookies.set(
      FALLBACK,
      encodeURIComponent(await earlierChoice(entry, "rejectAll")),
    );
    shared.writeCookie.mockClear();
    shared.storage.removeItem.mockClear();
    shared.browser.full = true;
    shared.browser.removeFails = true;

    await started.client.rejectAll();
    await settle();

    expect(page.document.querySelector('[role="alert"]')?.textContent).toMatch(
      /could not save/u,
    );
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(shared.local.get(STORAGE_KEY)).toBe(grant);
    expect(started.client.getSnapshot().lastPersistenceStatus).toBe("failed");
    expect(shared.cookies.get(FALLBACK)).toContain(
      encodeURIComponent('"method":"reject-all"'),
    );
    expect(
      shared.writeCookie.mock.calls.every(
        ([write]) => !write.includes("Max-Age=0"),
      ),
    ).toBe(true);
  });

  it("stores a withdrawal in the cookie when Web Storage is full", async () => {
    const shared = site();
    shared.local.set(STORAGE_KEY, await earlierChoice(entry, "acceptAll"));
    const page = openPage(shared);
    const started = await start(entry, page, shared);
    shared.browser.full = true;

    await started.client.withdrawConsent();

    expect(shared.local.has(STORAGE_KEY)).toBe(false);
    expect(shared.cookies.get(FALLBACK)).toEqual(
      expect.stringContaining(encodeURIComponent('"method":"withdrawal"')),
    );
    expect(started.client.getSnapshot().lastPersistenceStatus).toBe(
      "confirmed",
    );
  });

  it("only reads or clears its own port's refusal", async () => {
    const first = site();
    first.origin.url = "https://shop.example.test:8443";
    const second = site(first.jar);
    second.origin.url = "https://shop.example.test:9443";
    const choosing = openPage(first);
    const started = await start(entry, choosing, first);
    first.browser.full = true;
    await started.client.rejectAll();

    const other = openPage(second);
    const independent = await start(entry, other, second);
    expect(other.document.querySelector(".oc-bar")).not.toBeNull();
    await independent.client.acceptAll();

    const restored = await start(entry, openPage(first), first);
    expect(restored.client.getSnapshot().record?.method).toBe("reject-all");
    expect(first.cookies.has(fallbackName(STORAGE_KEY, "8443"))).toBe(true);
    expect(second.writeCookie).not.toHaveBeenCalled();
  });
  it("does not take an HTTPS refusal over on http://localhost", async () => {
    const secure = site();
    secure.origin.url = "https://localhost:8443";
    secure.cookies.set(
      fallbackName(STORAGE_KEY, "8443"),
      encodeURIComponent(await earlierChoice(entry, "rejectAll")),
    );
    const plain = site(secure.jar);
    plain.origin.url = "http://localhost:8443";
    const page = openPage(plain);
    const started = await start(entry, page, plain);

    expect(started.client.getSnapshot().record).toBeUndefined();
    expect(page.document.querySelector(".oc-bar")).not.toBeNull();
    await started.client.acceptAll();
    expect(plain.writeCookie).not.toHaveBeenCalled();
  });

  it("keeps a refusal another tab stores during the failed write", async () => {
    const shared = site();
    const predecessor = await earlierChoice(entry, "acceptAll");
    shared.local.set(STORAGE_KEY, predecessor);
    const other = site(shared.jar);
    other.local.set(STORAGE_KEY, predecessor);
    other.browser.now += 1_000;
    const elsewhere = await start(entry, openPage(other), other);
    await elsewhere.client.rejectAll();
    const otherChoice = other.local.get(STORAGE_KEY);
    if (otherChoice === undefined)
      throw new Error("The other tab must save its refusal.");
    const started = await start(entry, openPage(shared), shared);
    shared.browser.full = true;
    shared.storage.setItem.mockImplementationOnce((key) => {
      shared.local.set(key, otherChoice);
      throw new DOMException("Storage is full", "QuotaExceededError");
    });

    await started.client.rejectAll();

    expect(shared.local.get(STORAGE_KEY)).toBe(otherChoice);
  });
});

const TWO_PURPOSES: PolicyDefinition = {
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
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

it("does not fall back for a choice that grants analytics and refuses advertising", async () => {
  const shared = site();
  const page = openPage(shared);
  const started = await start("bootstrapOpenCookie", page, shared, {
    bootstrap: { policyDefinition: TWO_PURPOSES },
  });
  shared.browser.full = true;

  await started.client.savePreferences(["analytics"]);
  await settle();

  expect(active(page)).toEqual([]);
  expect(shared.local.has(STORAGE_KEY)).toBe(false);
  expect(shared.writeCookie).not.toHaveBeenCalled();
  expect(page.document.querySelector('[role="alert"]')?.textContent).toMatch(
    /could not save/u,
  );
});
