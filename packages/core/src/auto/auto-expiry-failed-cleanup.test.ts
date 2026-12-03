import { describe, expect, it } from "vitest";

import {
  createAutoOpenCookieFactory,
  type AutoOpenCookieController,
  type ConsentRuntimeTransitionEffect,
} from "../auto.js";
import {
  createSequentialIdGenerator,
  createTestClock,
} from "./auto-product-test-fixtures.test-helper.js";

// The drop-in's own ports. The auto factory enforces each effect on the
// declared resources before the caller's reconcile hears it, and sends Google
// Consent Mode's update before the caller's broadcast hears it. When the
// visitor's decision expires and a declared cookie cannot be deleted, the
// denied update still goes out and the refresh still fails with the
// enforcement's error. A later refresh retries only the enforcement.

const CONSENT_DURATION_MS = 60_000;

function expiringAutoClient() {
  const clock = createTestClock();
  const values = new Map<string, string>();
  const heard: string[] = [];
  const updates: string[] = [];
  const cleanup = { fails: false };
  let active = false;
  const settled = { irreversibleEffects: [] };
  const controller: AutoOpenCookieController = {
    block: () => Promise.resolve(settled),
    cleanup: () =>
      cleanup.fails
        ? Promise.reject(new Error("Declared cookies could not be deleted."))
        : Promise.resolve(settled),
    discover: () => Promise.resolve(active ? "active" : "dormant"),
    start: () => {
      active = true;
      return Promise.resolve(settled);
    },
    stop: () => {
      active = false;
      return Promise.resolve();
    },
  };
  const permitted = (effect: ConsentRuntimeTransitionEffect) =>
    effect.runtime.permittedPurposeIds.join(", ") || "nothing";
  const client = createAutoOpenCookieFactory({
    consentDurationMs: CONSENT_DURATION_MS,
  }).create({
    broadcast: (effect) => {
      heard.push(`broadcast ${permitted(effect)}`);
      return Promise.resolve();
    },
    controllers: { "analytics-script": controller },
    google: {
      command: (
        _command: string,
        action: string,
        payload: { readonly analytics_storage: string },
      ) => {
        if (action === "update") updates.push(payload.analytics_storage);
      },
      mapping: { analyticsStorageResourceIds: ["analytics-script"] },
      mode: "basic",
    },
    idGenerator: createSequentialIdGenerator(),
    now: clock.now,
    persistence: {
      kind: "local-storage",
      storage: {
        getItem: (key) => values.get(key) ?? null,
        removeItem: (key) => {
          values.delete(key);
        },
        setItem: (key, value) => {
          values.set(key, value);
        },
      },
    },
    reconcile: (effect) => {
      heard.push(`reconcile ${permitted(effect)}`);
      return Promise.resolve();
    },
    resources: [{ id: "analytics-script", serviceId: "analytics-service" }],
  });
  return {
    cleanup,
    client,
    expire: () => {
      clock.advance(CONSENT_DURATION_MS + 1_000);
    },
    heard,
    updates,
  };
}

describe("the drop-in's ports at an expiry whose cleanup fails", () => {
  it("sends the denied update anyway, then retries only the cleanup", async () => {
    const { cleanup, client, expire, heard, updates } = expiringAutoClient();
    await client.initialize();
    await client.acceptAll();
    expect(updates.at(-1)).toBe("granted");
    heard.length = 0;
    updates.length = 0;
    cleanup.fails = true;
    expire();

    await expect(client.refresh()).rejects.toThrow("could not enforce");
    expect(heard).toEqual(["reconcile nothing", "broadcast nothing"]);
    expect(updates).toEqual(["denied"]);

    cleanup.fails = false;
    await client.refresh();
    expect(heard).toEqual([
      "reconcile nothing",
      "broadcast nothing",
      "reconcile nothing",
    ]);
    expect(updates).toEqual(["denied"]);
  });
});
