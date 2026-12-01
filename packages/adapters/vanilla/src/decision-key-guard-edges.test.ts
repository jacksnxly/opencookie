import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { bootstrapOpenCookie } from "./index.js";
import {
  deleteStores,
  parseDeclaredStores,
  type DeclaredStore,
} from "./storage-cleanup.js";

// Three edges the other decision-key-guard tests leave out: a storageKey with
// spaces around it, element patterns that could match one of OpenCookie's own
// names without spelling it, and a decision kept in sessionStorage.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const DECISION_REFUSAL = /could match OpenCookie's own stored decision/u;

function page(markup = "<main></main>") {
  const window = new Window({ url: "https://www.example.test/" });
  window.document.body.innerHTML = markup;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document: window.document as unknown as Document, window };
}

describe("an element declaration that matches a storageKey given with spaces around it", () => {
  it("never deletes the decision, which the store keeps under the trimmed key", async () => {
    const { document, window } = page(
      [
        '<script type="text/plain" data-src="https://tracker.example.test/t.js"',
        ' data-oc-resource="tracker" data-oc-category="analytics"',
        ' data-oc-stores="local:site.*"></script>',
      ].join(""),
    );
    const started = bootstrapOpenCookie({
      document,
      storageKey: " site.consent ",
    });
    await started.ready;
    await started.client.rejectAll();
    await settle();
    window.localStorage.setItem("site.analytics-id", "vendor-id");
    started.destroy();
    await settle();

    // The cleanup still deletes the rest of what the pattern matches.
    expect(window.localStorage.getItem("site.analytics-id")).toBeNull();
    expect(window.localStorage.getItem("site.consent")).toContain(
      '"method":"reject-all"',
    );
    window.close();
  });
});

describe("parseDeclaredStores", () => {
  it.each([
    "cookie:open*",
    "cookie:__Host-*",
    "cookie:__Secure-open*",
    "local:open*",
    "session:o*",
  ])(
    "refuses %s, a pattern that could match one of OpenCookie's own names",
    (value) => {
      expect(() => parseDeclaredStores(value)).toThrow(DECISION_REFUSAL);
    },
  );
});

describe("deleteStores in sessionStorage", () => {
  it("keeps OpenCookie's own keys and the keys it is told to keep", () => {
    const { document, window } = page();
    window.sessionStorage.setItem("opencookie.consent", "{}");
    window.sessionStorage.setItem("site.consent", "{}");
    window.sessionStorage.setItem("ph_x", "{}");
    // Built directly, past the parsers: a name for every key.
    const stores: readonly DeclaredStore[] = [
      { kind: "session", name: "opencookie.consent", prefix: false },
      { kind: "session", name: "site.consent", prefix: false },
      { kind: "session", name: "ph_x", prefix: false },
    ];

    deleteStores(
      document,
      stores,
      "analytics",
      (name) => name === "site.consent",
    );

    expect(window.sessionStorage.getItem("opencookie.consent")).toBe("{}");
    expect(window.sessionStorage.getItem("site.consent")).toBe("{}");
    expect(window.sessionStorage.getItem("ph_x")).toBeNull();
    window.close();
  });
});
