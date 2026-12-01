import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "@opencookie-dev/core";
import { createCookieDecisionStore } from "@opencookie-dev/core/infrastructure";
import { createConsentCookieReader } from "@opencookie-dev/core/server";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// The real path: the browser runtime writes the consent cookie, and a server
// reads the same cookie from the request with the same installed policy.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const purpose = (id: string, label: string): PolicyPurposeDefinition => ({
  dataCategoryIds: ["usage-event"],
  disclosure: `${label} disclosure.`,
  id,
  label,
  operationIds: ["aggregate-measurement"],
  providerIds: ["site-operator"],
  recipientIds: ["site-operator"],
  retentionIds: ["session"],
});

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "aggregate-measurement" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    purpose("analytics", "Analytics"),
    purpose("advertising", "Advertising"),
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "session" }],
};

function installed() {
  const defined = definePolicy(POLICY);
  if (!defined.ok) throw new Error("Test policy must be valid.");
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: defined.policy,
    policyVersion: "policy-1",
  });
  return {
    catalogueDigest: snapshot.catalogueDigest,
    catalogueRevision: "catalogue-1",
    decisionSurfaceDigest: snapshot.decisionSurfaceDigest,
    policy: POLICY,
    policyVersion: "policy-1",
  };
}

describe("a server reading what the browser stored", () => {
  it("sees the purposes the visitor permitted, then the withdrawal", async () => {
    const window = new Window({ url: "https://app.example.test/" });
    window.document.body.innerHTML = "<main></main>";
    const document = window.document as unknown as Document;
    const store = createCookieDecisionStore({
      hostname: "app.example.test",
      jar: {
        read: () => document.cookie,
        write: (serialized) => {
          document.cookie = serialized;
        },
      },
      key: "site_consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    });
    const installedPolicy = installed();
    const reader = createConsentCookieReader({
      installedPolicy,
      key: "site_consent",
    });
    const started = bootstrapOpenCookie({ document, installedPolicy, store });
    await started.ready;

    expect(reader.read(document.cookie, { now: Date.now() })).toMatchObject({
      permittedPurposeIds: [],
      status: "first-visit",
    });

    await started.client.savePreferences(["analytics"]);
    await settle();

    expect(reader.read(document.cookie, { now: Date.now() })).toMatchObject({
      method: "granular",
      permittedPurposeIds: ["analytics"],
      prompt: false,
      status: "active",
    });

    await started.client.withdrawConsent();
    await settle();

    expect(reader.read(document.cookie, { now: Date.now() })).toMatchObject({
      permittedPurposeIds: [],
      status: "withdrawn",
    });
    started.destroy();
    window.close();
  });
});
