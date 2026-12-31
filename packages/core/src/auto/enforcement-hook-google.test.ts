import { describe, expect, it } from "vitest";

import {
  createAutoOpenCookieFactory,
  type AutoOpenCookieRuntimeOptions,
} from "../auto.js";
import {
  createMemoryStorage,
  createSequentialIdGenerator,
} from "./auto-product-test-fixtures.test-helper.js";

// A site can enforce the current access whenever it likes. While a grant is
// being announced, the snapshot still permits nothing, but Google has already
// heard the grant and hears it only once.

type Command = NonNullable<AutoOpenCookieRuntimeOptions["google"]>["command"];

function page() {
  const analytics: string[] = [];
  const command: Command = (_consent, _action, { analytics_storage }) => {
    analytics.push(analytics_storage);
  };
  let enforce: () => Promise<void> = () => Promise.resolve();
  const client = createAutoOpenCookieFactory({
    consentDurationMs: 60_000,
  }).create({
    broadcast: () => enforce(),
    google: {
      command,
      mapping: { analyticsStorageResourceIds: ["analytics-script"] },
      mode: "basic",
    },
    idGenerator: createSequentialIdGenerator(),
    now: () => 1_000,
    onEnforcementReady: (enforceCurrentAccess) => {
      enforce = enforceCurrentAccess;
    },
    persistence: {
      kind: "local-storage",
      storage: createMemoryStorage().storage,
    },
    resources: [{ id: "analytics-script", serviceId: "analytics-service" }],
  });
  return { analytics, client, enforce: () => enforce() };
}

describe("the enforcement hook with Google Consent Mode", () => {
  it("leaves the grant Google just heard alone when a site enforces inside broadcast", async () => {
    const { analytics, client, enforce } = page();
    await client.initialize();

    expect(await client.acceptAll()).toMatchObject({ outcome: "committed" });
    await enforce();
    expect(client.getSnapshot().runtime.permittedPurposeIds).toHaveLength(1);
    expect(analytics).toEqual(["denied", "granted"]);
  });

  it("sends a withdrawal's denial once when a site enforces inside broadcast", async () => {
    const { analytics, client } = page();
    await client.initialize();
    await client.acceptAll();

    expect(await client.withdrawConsent()).toMatchObject({
      outcome: "committed",
    });
    expect(analytics).toEqual(["denied", "granted", "denied"]);
  });
});
