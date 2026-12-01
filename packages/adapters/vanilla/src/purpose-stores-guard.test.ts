import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie } from "./index.js";
import { parsePurposeStores } from "./storage-cleanup.js";

// What a site declares for its vendors must never reach OpenCookie's own
// stored decision: deleting it would erase a refusal and ask the visitor
// again. A cookie that cannot be deleted is reported even when the site
// passes no onError, as a declared element's storage is.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function page() {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  return { document: window.document as unknown as Document, window };
}

const refusal = (token: string) =>
  new TypeError(
    `purposeStores cannot declare "${token}": it could match OpenCookie's own stored decision.`,
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe("OpenCookie's own stored decision", () => {
  it.each([
    ["local:opencookie.consent"],
    ["cookie:opencookie-consent"],
    ["local:opencookie*"],
    ["cookie:open*"],
    ["session:o*e"],
    ["local:opencookie.consent.copy"],
  ])("is never declared as a purpose's storage: %s", (token) => {
    const { document, window } = page();

    expect(() =>
      bootstrapOpenCookie({
        document,
        purposeStores: { analytics: [token] },
      }),
    ).toThrow(refusal(token));
    expect(document.querySelector("[data-oc-root]")).toBeNull();
    window.close();
  });

  it("is never declared under the bootstrap's own storage key", () => {
    const { document, window } = page();

    expect(() =>
      bootstrapOpenCookie({
        document,
        purposeStores: { analytics: ["cookie:_ga*", "local:site.*"] },
        storageKey: "site.consent",
      }),
    ).toThrow(refusal("local:site.*"));
    expect(document.querySelector("[data-oc-root]")).toBeNull();
    window.close();
  });

  it("leaves names that cannot match it declarable", async () => {
    const { document, window } = page();
    window.localStorage.setItem("site.prefs", "{}");

    const started = bootstrapOpenCookie({
      document,
      purposeStores: {
        analytics: ["cookie:openx*", "local:op", "local:site.prefs"],
      },
      storageKey: "site.consent",
    });
    await started.ready;
    await settle();

    expect(window.localStorage.getItem("site.prefs")).toBeNull();
    await started.client.rejectAll();
    await settle();
    expect(window.localStorage.getItem("site.consent")).not.toBeNull();
    started.destroy();
    window.close();
  });

  it("is refused by the one validator every entry point uses", () => {
    expect(() =>
      parsePurposeStores({ analytics: ["local:opencookie*"] }, ["analytics"]),
    ).toThrow(refusal("local:opencookie*"));
    expect(
      parsePurposeStores({ analytics: ["local:ph_*_posthog"] }, ["analytics"])
        .get("analytics")
        ?.map(({ name }) => name),
    ).toEqual(["ph_*_posthog"]);
  });
});

describe("a declared cookie that cannot be deleted", () => {
  it("is reported to the console when the site passes no onError", async () => {
    const { document, window } = page();
    Object.defineProperty(window.document, "cookie", {
      configurable: true,
      get: () => "ph_phc1_posthog=1",
      set: () => undefined,
    });
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const started = bootstrapOpenCookie({
      document,
      purposeStores: { analytics: ["cookie:ph_*_posthog"] },
    });
    await started.ready;
    await settle();

    expect(logged).toHaveBeenCalledWith(
      "OpenCookie could not delete a purpose's declared storage.",
      new Error(
        "Declared cookies for analytics could not be deleted: ph_phc1_posthog.",
      ),
    );
    started.destroy();
    window.close();
  });
});
