import type { PolicyDefinition } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// While a new choice is stored, the announced list changes only when what the
// visitor permits changes. An unchanged list announces nothing, so a bridge
// never hears a change that is not one.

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

async function storedThen(
  stored: readonly string[],
  choose: (client: ReturnType<typeof bootstrapOpenCookie>["client"]) => unknown,
): Promise<OpenCookieChangeDetail[]> {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  const document = window.document as unknown as Document;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const started = bootstrapOpenCookie({
    document,
    policyDefinition: TWO_PURPOSES,
  });
  await started.ready;
  await started.client.savePreferences(stored);
  await settle();
  expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
    stored,
  );
  const events: OpenCookieChangeDetail[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  });

  await choose(started.client);
  await settle();

  started.destroy();
  window.close();
  return events;
}

describe("an announced list that does not change", () => {
  it("is not announced again while accepting all is stored", async () => {
    const events = await storedThen(["analytics"], (client) =>
      client.acceptAll(),
    );

    expect(events).toEqual([
      { permitted: ["advertising", "analytics"], restored: false, revoked: [] },
    ]);
  });

  it("is not announced again once a narrowing is stored", async () => {
    const events = await storedThen(["advertising", "analytics"], (client) =>
      client.savePreferences(["analytics"]),
    );

    expect(events).toEqual([
      { permitted: ["analytics"], restored: false, revoked: ["advertising"] },
    ]);
  });

  it("is not announced for the same choice again", async () => {
    const events = await storedThen(["analytics"], (client) =>
      client.savePreferences(["analytics"]),
    );

    expect(events).toEqual([]);
  });
});
