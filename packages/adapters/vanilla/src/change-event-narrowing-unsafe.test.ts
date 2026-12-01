import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// A write the browser drops without an error cannot be read back, so the
// visitor's decision is unknown: the stored one is deleted, nothing is
// permitted, and the new choice waits for a retry. A purpose that choice
// would keep is then announced as revoked at once, so a bridge stops its
// vendor, and never stays announced as permitted while nothing permits it.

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

describe("a changed choice whose write is lost", () => {
  it("announces the kept purpose as revoked when the stored decision is gone", async () => {
    const window = new Window({ url: "https://shop.example.test/" });
    window.document.body.innerHTML = "<main></main>";
    const document = window.document as unknown as Document;
    const events: OpenCookieChangeDetail[] = [];
    document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
      events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
    });
    vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
    let writable = true;
    const writtenKeys = new Set<string>();
    const storage = {
      getItem: (key: string) => window.localStorage.getItem(key),
      removeItem: (key: string) => {
        window.localStorage.removeItem(key);
      },
      // Once writes stop, each one is dropped without an error.
      setItem: (key: string, value: string) => {
        if (!writable) return;
        writtenKeys.add(key);
        window.localStorage.setItem(key, value);
      },
    };
    const storedDecisions = () =>
      [...writtenKeys]
        .map((key) => window.localStorage.getItem(key))
        .filter((value) => value !== null);
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      storage,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settle();
    expect(events.at(-1)?.permitted).toEqual(["analytics"]);
    expect(storedDecisions()).toHaveLength(1);
    const before = events.length;

    writable = false;
    await started.client.acceptAll().catch(() => undefined);
    await settle();

    expect(events.slice(before)).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
    ]);
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(storedDecisions()).toEqual([]);
    started.destroy();
    window.close();
  });
});
