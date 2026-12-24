import type {
  ConsentRuntimeDecisionResult,
  PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// A choice that drops a purpose's dependency stops that purpose too, though
// the choice still records it as granted. That purpose is a narrowing: it is
// announced revoked at once, while the choice is stored, and never kept as
// permitted until the write, or forever when the write fails.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const purpose = (id: string) => ({
  dataCategoryIds: ["usage-event"],
  disclosure: `Uses ${id}.`,
  id,
  operationIds: ["measure"],
  providerIds: ["site-operator"],
  recipientIds: ["site-operator"],
  retentionIds: ["thirteen-months"],
});

// Advertising requires analytics.
const DEPENDENT: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    { ...purpose("advertising"), dependsOn: ["analytics"] },
    purpose("analytics"),
  ] as unknown as PolicyDefinition["purposes"],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

const outcomeOf = (result: ConsentRuntimeDecisionResult) => ({
  codes:
    "diagnostics" in result
      ? (result.diagnostics ?? []).map(({ code }) => code)
      : [],
  outcome: result.outcome,
});

// Once armed, the first write stages the choice and the second activates it.
function start(activationFails: boolean) {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  const document = window.document as unknown as Document;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  let armedWrites: number | undefined;
  const storage = {
    getItem: (key: string) => window.localStorage.getItem(key),
    removeItem: (key: string) => {
      window.localStorage.removeItem(key);
    },
    setItem: (key: string, value: string) => {
      if (armedWrites !== undefined) {
        armedWrites += 1;
        if (activationFails && armedWrites >= 2) {
          throw new Error("Storage write unavailable.");
        }
      }
      window.localStorage.setItem(key, value);
    },
  };
  const started = bootstrapOpenCookie({
    document,
    policyDefinition: DEPENDENT,
    storage,
  });
  const events: OpenCookieChangeDetail[] = [];
  const pendingAtDispatch: boolean[] = [];
  const arm = () => {
    armedWrites = 0;
    document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
      events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
      pendingAtDispatch.push(
        started.client.getSnapshot().grantActivation === "pending",
      );
    });
  };
  return { arm, events, pendingAtDispatch, started, window };
}

describe("a changed choice that drops a purpose's dependency", () => {
  it("announces the purpose and its dependency revoked at once", async () => {
    const { arm, events, pendingAtDispatch, started, window } = start(false);
    await started.ready;
    await started.client.savePreferences(["advertising", "analytics"]);
    await settle();
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "advertising",
      "analytics",
    ]);
    arm();

    await started.client.savePreferences(["advertising"]);
    await settle();

    expect(events).toEqual([
      { permitted: [], restored: false, revoked: ["advertising", "analytics"] },
    ]);
    expect(pendingAtDispatch).toEqual([true]);
    started.destroy();
    window.close();
  });

  it("announces the same revocation once when the activation write fails", async () => {
    const { arm, events, pendingAtDispatch, started, window } = start(true);
    await started.ready;
    await started.client.savePreferences(["advertising", "analytics"]);
    await settle();
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "advertising",
      "analytics",
    ]);
    arm();

    const result = await started.client.savePreferences(["advertising"]);
    await settle();

    expect(events).toEqual([
      { permitted: [], restored: false, revoked: ["advertising", "analytics"] },
    ]);
    expect(pendingAtDispatch).toEqual([true]);
    expect(outcomeOf(result)).toEqual({
      codes: ["grant-activation-unconfirmed"],
      outcome: "pending",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    started.destroy();
    window.close();
  });
});
