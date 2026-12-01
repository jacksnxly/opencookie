import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// What a declared purpose wrote is gone before `opencookie:change` reports the
// purpose revoked, even when the revocation comes from a write that lost the
// decision: the browser ignored it, OpenCookie could not confirm it, deleted
// the uncertain decision and permits nothing. A purpose that a stored choice
// keeps still keeps what its vendor wrote.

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

const VENDOR_KEY = "an_id";

type Writes = "store" | "ignore" | "throw";

/**
 * A page whose decision lives in storage that stores, silently ignores or
 * rejects each write, with a vendor key for analytics already in place and
 * every `opencookie:change` recorded with what the vendor key held then.
 */
async function analyticsAllowed() {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  const document = window.document as unknown as Document;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  let writes: Writes = "store";
  const storage = {
    getItem: (key: string) => window.localStorage.getItem(key),
    removeItem: (key: string) => {
      window.localStorage.removeItem(key);
    },
    setItem: (key: string, value: string) => {
      if (writes === "throw") throw new Error("Storage write unavailable.");
      if (writes === "store") window.localStorage.setItem(key, value);
    },
  };
  const seen: {
    readonly detail: OpenCookieChangeDetail;
    readonly vendorKey: string | null;
  }[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    seen.push({
      detail: (event as CustomEvent<OpenCookieChangeDetail>).detail,
      vendorKey: window.localStorage.getItem(VENDOR_KEY),
    });
  });
  const started = bootstrapOpenCookie({
    document,
    policyDefinition: TWO_PURPOSES,
    purposeStores: { analytics: ["local:an_*"] },
    storage,
  });
  await started.ready;
  await started.client.savePreferences(["analytics"]);
  await settle();
  window.localStorage.setItem(VENDOR_KEY, "visitor-1");
  const before = seen.length;
  return {
    events: () => seen.slice(before),
    started,
    vendorKey: () => window.localStorage.getItem(VENDOR_KEY),
    window,
    writes: (next: Writes) => {
      writes = next;
    },
  };
}

describe("a purpose's declared storage after a changed choice", () => {
  it("is gone before the revocation is announced when the browser ignores the write", async () => {
    const page = await analyticsAllowed();

    page.writes("ignore");
    await page.started.client.acceptAll().catch(() => undefined);
    await settle();

    expect(page.events()).toEqual([
      {
        detail: { permitted: [], restored: false, revoked: ["analytics"] },
        vendorKey: null,
      },
    ]);
    expect(
      page.started.client.getSnapshot().runtime.permittedPurposeIds,
    ).toEqual([]);
    expect(page.vendorKey()).toBeNull();
    page.started.destroy();
    page.window.close();
  });

  it("is kept while a choice that keeps the purpose is stored", async () => {
    const page = await analyticsAllowed();

    await page.started.client.acceptAll();
    await settle();

    expect(page.events().length).toBeGreaterThan(0);
    expect(page.events().map((event) => event.vendorKey)).toEqual(
      page.events().map(() => "visitor-1"),
    );
    expect(
      page.started.client.getSnapshot().runtime.permittedPurposeIds,
    ).toEqual(["advertising", "analytics"]);
    expect(page.vendorKey()).toBe("visitor-1");
    page.started.destroy();
    page.window.close();
  });

  it("is kept when storing a choice that keeps the purpose fails", async () => {
    const page = await analyticsAllowed();

    page.writes("throw");
    await page.started.client.acceptAll().catch(() => undefined);
    await settle();

    expect(page.events().map((event) => event.vendorKey)).toEqual(
      page.events().map(() => "visitor-1"),
    );
    expect(
      page.started.client.getSnapshot().runtime.permittedPurposeIds,
    ).toEqual(["analytics"]);
    expect(page.vendorKey()).toBe("visitor-1");
    page.started.destroy();
    page.window.close();
  });
});
