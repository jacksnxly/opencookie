import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// The default store saves the decision under the trimmed storageKey, so the
// guard reads the key as the store does, and a key that is not one is
// reported as the store reports it.

function page() {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  return { document: window.document as unknown as Document, window };
}

describe("the bootstrap's storage key", () => {
  it("is guarded as the store saves it, without the spaces around it", () => {
    const { document, window } = page();

    expect(() =>
      bootstrapOpenCookie({
        document,
        purposeStores: { analytics: ["local:site.consent"] },
        storageKey: " site.consent ",
      }),
    ).toThrow(
      new TypeError(
        `purposeStores cannot declare "local:site.consent": it could match OpenCookie's own stored decision.`,
      ),
    );
    expect(document.querySelector("[data-oc-root]")).toBeNull();
    window.close();
  });

  it("is reported as the store reports it when it is not a key", () => {
    const { document, window } = page();

    expect(() =>
      bootstrapOpenCookie({
        document,
        purposeStores: { analytics: ["local:site.*"] },
        storageKey: 42 as never,
      }),
    ).toThrow(new TypeError("Storage key cannot be blank."));
    expect(document.querySelector("[data-oc-root]")).toBeNull();
    window.close();
  });
});
