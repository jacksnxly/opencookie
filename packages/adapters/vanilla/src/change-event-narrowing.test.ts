import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// A purpose the visitor keeps is never announced as revoked while a new
// choice that grants another purpose is stored. A bridge that stops its
// vendor on `revoked` and starts it on `permitted` would otherwise reset it
// (an analytics SDK's identity, for one) for a choice that never revoked it.
// A real narrowing is still announced at once, and a grant once it is stored.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const TWO_PURPOSES: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: ["advertising", "analytics"].map((id) => ({
    dataCategoryIds: ["usage-event"],
    disclosure: `Uses ${id}.`,
    id,
    operationIds: ["measure"],
    providerIds: ["site-operator"],
    recipientIds: ["site-operator"],
    retentionIds: ["thirteen-months"],
  })) as unknown as PolicyDefinition["purposes"],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

function page() {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  const document = window.document as unknown as Document;
  const events: OpenCookieChangeDetail[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  });
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document, events, window };
}

const revokedIn = (events: readonly OpenCookieChangeDetail[]) =>
  events.flatMap((event) => event.revoked);

describe("a changed choice that keeps a purpose", () => {
  it("never announces the kept purpose as revoked when the visitor accepts all", async () => {
    const { document, events, window } = page();
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settle();
    expect(events.at(-1)?.permitted).toEqual(["analytics"]);
    const before = events.length;

    await started.client.acceptAll();
    await settle();

    const after = events.slice(before);
    expect(revokedIn(after)).toEqual([]);
    expect(after.every((event) => event.permitted.includes("analytics"))).toBe(
      true,
    );
    expect(events.at(-1)).toEqual({
      permitted: ["advertising", "analytics"],
      restored: false,
      revoked: [],
    });
    started.destroy();
    window.close();
  });

  it("announces only the purpose a narrower choice drops", async () => {
    const { document, events, window } = page();
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
    });
    await started.ready;
    await started.client.acceptAll();
    await settle();
    const before = events.length;

    await started.client.savePreferences(["analytics"]);
    await settle();

    const after = events.slice(before);
    expect(revokedIn(after)).toEqual(["advertising"]);
    expect(after.every((event) => event.permitted.includes("analytics"))).toBe(
      true,
    );
    expect(events.at(-1)).toEqual({
      permitted: ["analytics"],
      restored: false,
      revoked: ["advertising"],
    });
    started.destroy();
    window.close();
  });

  it("announces a purpose the new choice drops at once, and the one it grants once stored", async () => {
    const { document, events, window } = page();
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settle();
    const before = events.length;

    await started.client.savePreferences(["advertising"]);
    await settle();

    expect(events.slice(before)).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
      { permitted: ["advertising"], restored: false, revoked: [] },
    ]);
    started.destroy();
    window.close();
  });

  it("announces nothing when storing a choice that keeps a purpose fails", async () => {
    const { document, events, window } = page();
    let writable = true;
    const storage = {
      getItem: (key: string) => window.localStorage.getItem(key),
      removeItem: (key: string) => {
        window.localStorage.removeItem(key);
      },
      setItem: (key: string, value: string) => {
        if (!writable) throw new Error("Storage write unavailable.");
        window.localStorage.setItem(key, value);
      },
    };
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      storage,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settle();
    const before = events.length;

    writable = false;
    await started.client.acceptAll().catch(() => undefined);
    await settle();

    const after = events.slice(before);
    expect(revokedIn(after)).toEqual([]);
    expect(after.some((event) => event.permitted.includes("advertising"))).toBe(
      false,
    );
    started.destroy();
    window.close();
  });
});
