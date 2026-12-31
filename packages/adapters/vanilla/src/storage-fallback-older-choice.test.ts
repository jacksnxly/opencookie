import { describe, expect, it } from "vitest";

import { defaultBrowserStorage } from "./product-composition.js";
import {
  FALLBACK,
  STORAGE_KEY,
  openPage,
  site,
} from "./storage-fallback.test-helpers.js";

const REFUSAL =
  '{"record":{"decisions":{"analytics":"denied"}},"schemaVersion":1}';

describe("the fallback cookie and the choice before it", () => {
  it.each([true, false])(
    "replaces the old local choice only after cookie readback (cookie dropped: %s)",
    (dropCookieWrites) => {
      const shared = site();
      const page = openPage(shared);
      shared.local.set(STORAGE_KEY, "older choice");
      shared.browser.full = true;
      shared.browser.dropCookieWrites = dropCookieWrites;
      const storage = defaultBrowserStorage(page.document);

      expect(storage.getItem(STORAGE_KEY)).toBe("older choice");
      if (dropCookieWrites) {
        expect(() => {
          storage.setItem(STORAGE_KEY, REFUSAL);
        }).toThrow("Storage is full");
        expect(shared.local.get(STORAGE_KEY)).toBe("older choice");
      } else {
        storage.setItem(STORAGE_KEY, REFUSAL);
        expect(shared.local.has(STORAGE_KEY)).toBe(false);
        expect(storage.getItem(STORAGE_KEY)).toBe(REFUSAL);
        expect(shared.cookies.get(FALLBACK)).toBe(encodeURIComponent(REFUSAL));
      }
    },
  );

  it("reads an emptied refusal cookie as nothing stored", () => {
    const shared = site();
    shared.cookies.set(FALLBACK, "");
    const page = openPage(shared);

    expect(page.document.cookie).toContain(`${FALLBACK}=`);
    expect(
      defaultBrowserStorage(page.document).getItem(STORAGE_KEY),
    ).toBeNull();
  });

  // A purpose may carry any name, also one the record itself uses.
  it.each(["granted", "adGrant", "pendingGrant"])(
    "keeps a refusal of a purpose named %s",
    (purposeId) => {
      const shared = site();
      const page = openPage(shared);
      shared.browser.full = true;
      const raw = REFUSAL.replace("analytics", purposeId);
      const storage = defaultBrowserStorage(page.document);
      storage.getItem(STORAGE_KEY);

      storage.setItem(STORAGE_KEY, raw);
      expect(storage.getItem(STORAGE_KEY)).toBe(raw);
    },
  );

  it.each(["pendingGrant", "stagedGrant"])(
    "does not fall back for an envelope with %s",
    (field) => {
      const shared = site();
      const page = openPage(shared);
      shared.browser.full = true;
      const raw = REFUSAL.replace(
        '"schemaVersion":1',
        `"${field}":{},"schemaVersion":1`,
      );
      const storage = defaultBrowserStorage(page.document);
      storage.getItem(STORAGE_KEY);

      expect(() => {
        storage.setItem(STORAGE_KEY, raw);
      }).toThrow("Storage is full");
      expect(shared.writeCookie).not.toHaveBeenCalled();
    },
  );
});
