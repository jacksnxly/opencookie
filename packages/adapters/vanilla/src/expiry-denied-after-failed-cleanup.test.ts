import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// A visitor's decision expires and deleting a cookie the analytics script
// declared fails. OpenCookie permits nothing, so Consent Mode must hear it:
// gtag gets its denied update even though the cleanup threw.

const NOW = 1_700_000_000_000;

// A jar that holds the cookie the vendor wrote and ignores every write, like
// a cookie script cannot delete (a stuck jar, a server-set HttpOnly cookie).
function installStuckVendorCookie(window: Window) {
  const jar = new Map([["an_1", "1"]]);
  Object.defineProperty(window.document, "cookie", {
    configurable: true,
    get: () => [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    set: () => undefined,
  });
}

describe("Consent Mode at expiry when a declared cookie cannot be deleted", () => {
  it("sends Consent Mode's denied update at expiry when a declared cookie cannot be deleted", async () => {
    const window = new Window({ url: "https://shop.example.test/" });
    window.document.body.innerHTML =
      '<script type="text/plain" data-src="https://tracker.example.test/t.js" data-oc-resource="tracker" data-oc-category="analytics" data-oc-stores="cookie:an_*"></script>';
    const document = window.document as unknown as Document;
    vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const calls: unknown[][] = [];
    let elapsed = 0;
    const started = bootstrapOpenCookie({
      consentDurationMs: 60_000,
      document,
      googleConsentMode: {
        command: (...call: unknown[]) => calls.push(call),
        mode: "basic",
        purposeMapping: {
          adPersonalizationPurposeIds: [],
          adStoragePurposeIds: [],
          adUserDataPurposeIds: [],
          analyticsStoragePurposeIds: ["analytics"],
        },
      },
      now: () => NOW + elapsed,
      onError: () => undefined,
    });
    await started.ready;
    await started.client.acceptAll();
    expect(calls.at(-1)?.[2]).toMatchObject({ analytics_storage: "granted" });
    installStuckVendorCookie(window);
    const callsBefore = calls.length;

    elapsed = 61_000;
    await expect(started.client.refresh()).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The cookie is still there: the cleanup failed.
    expect(document.cookie).toBe("an_1=1");
    expect(calls.length).toBeGreaterThan(callsBefore);
    expect(calls.at(-1)).toEqual([
      "consent",
      "update",
      expect.objectContaining({ analytics_storage: "denied" }),
    ]);
    started.destroy();
    consoleError.mockRestore();
    window.close();
  });
});
