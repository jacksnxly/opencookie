import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// A visitor's decision expires and deleting a cookie the analytics script
// declared fails. OpenCookie permits nothing, so Consent Mode must hear it:
// gtag gets its denied update even though the cleanup threw.

const NOW = 1_700_000_000_000;

// A jar that holds the cookie the vendor wrote and records every write
// without applying it, like a cookie script cannot delete (a stuck jar, a
// server-set HttpOnly cookie).
function installStuckVendorCookie(window: Window) {
  const jar = new Map([["an_1", "1"]]);
  const writes: string[] = [];
  Object.defineProperty(window.document, "cookie", {
    configurable: true,
    get: () => [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    set: (value: string) => {
      writes.push(value);
    },
  });
  return writes;
}

function deletesAn1(write: string): boolean {
  return (
    write.startsWith("an_1=") &&
    (/max-age=0/i.test(write) ||
      /expires=\w{3}, \d{2} \w{3} (19|1970)/i.test(write))
  );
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
    const writes = installStuckVendorCookie(window);
    const callsBefore = calls.length;

    elapsed = 61_000;
    await expect(started.client.refresh()).rejects.toThrow("could not enforce");
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The cleanup tried to delete the cookie, and the cookie is still there.
    expect(writes.some(deletesAn1)).toBe(true);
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

  it("reports the failed cookie deletion when Consent Mode's update fails too", async () => {
    const window = new Window({ url: "https://shop.example.test/" });
    window.document.body.innerHTML =
      '<script type="text/plain" data-src="https://tracker.example.test/t.js" data-oc-resource="tracker" data-oc-category="analytics" data-oc-stores="cookie:an_*"></script>';
    const document = window.document as unknown as Document;
    vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const gtagFailure = new Error("gtag failed");
    let failDenied = false;
    let deniedAttempts = 0;
    let elapsed = 0;
    const reported: unknown[] = [];
    const started = bootstrapOpenCookie({
      consentDurationMs: 60_000,
      document,
      googleConsentMode: {
        command: (...call: unknown[]) => {
          const values = call[2] as { analytics_storage?: string } | undefined;
          if (failDenied && values?.analytics_storage === "denied") {
            deniedAttempts += 1;
            throw gtagFailure;
          }
        },
        mode: "basic",
        purposeMapping: {
          adPersonalizationPurposeIds: [],
          adStoragePurposeIds: [],
          adUserDataPurposeIds: [],
          analyticsStoragePurposeIds: ["analytics"],
        },
      },
      now: () => NOW + elapsed,
      onError: (error: unknown) => {
        reported.push(error);
      },
    });
    await started.ready;
    await started.client.acceptAll();
    installStuckVendorCookie(window);
    failDenied = true;
    reported.length = 0;

    elapsed = 61_000;
    // The page's own refresh, as a returning visitor triggers it, reports to
    // onError. Only the cleanup's failure says a declared cookie stayed.
    window.dispatchEvent(new window.Event("pageshow"));
    await vi.waitFor(() => {
      expect(reported).toContainEqual(
        expect.objectContaining({
          message: expect.stringContaining("could not enforce") as string,
        }),
      );
    });
    await expect(started.client.refresh()).rejects.toThrow("could not enforce");
    // The denied update was attempted, so a skipped broadcast would fail here.
    expect(deniedAttempts).toBeGreaterThan(0);
    // The cleanup's failure is the only one reported: the denied update's own
    // failure is not.
    expect(
      reported.filter(
        (error) =>
          !String((error as { message?: unknown }).message).includes(
            "could not enforce",
          ),
      ),
    ).toEqual([]);
    started.destroy();
    consoleError.mockRestore();
    window.close();
  });
});
