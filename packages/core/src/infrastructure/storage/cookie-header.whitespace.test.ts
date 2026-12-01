import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
} from "../../domain.js";
import { createCookieDecisionStore } from "../../infrastructure.js";
import { createConsentCookieReader } from "../../server.js";

// A browser keeps every character but SP and HTAB as part of a cookie's name,
// and any sibling host can set a cookie without the __Host- prefix for the
// parent domain. A name padded with other whitespace, such as U+00A0, is
// therefore another cookie, and neither the browser's store nor the server's
// reader may take it for the decision. RFC 6265, section 5.2, trims only SP
// and HTAB.

const NOW = 1_800_000_000_000;
const KEY = "__Host-opencookie-consent";

const purpose = (id: string) => ({
  dataCategoryIds: ["usage-event"] as const,
  disclosure: `${id} disclosure.`,
  id,
  operationIds: ["aggregate-measurement"] as const,
  providerIds: ["site-operator"] as const,
  recipientIds: ["site-operator"] as const,
  retentionIds: ["session"] as const,
});

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "aggregate-measurement" }],
  providers: [{ id: "site-operator" }],
  purposes: [purpose("analytics"), purpose("advertising")],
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

const INSTALLED = installed();

/** A stored decision that grants or denies both purposes. */
function value(method: "accept-all" | "reject-all"): string {
  const decision = method === "accept-all" ? "granted" : "denied";
  return encodeURIComponent(
    JSON.stringify({
      record: {
        catalogueDigest: INSTALLED.catalogueDigest,
        decidedAt: NOW - 1000,
        decisionSurfaceDigest: INSTALLED.decisionSurfaceDigest,
        decisions: { advertising: decision, analytics: decision },
        expiresAt: NOW + 86_400_000,
        method,
        policyVersion: "policy-1",
        recordId: "record-1",
        revision: 1,
      },
      schemaVersion: 1,
    }),
  );
}

function store(header: string) {
  return createCookieDecisionStore({
    hostname: "example.test",
    jar: { read: () => header, write: () => undefined },
    key: KEY,
    schemaVersion: 1,
    secure: true,
  });
}

const reader = createConsentCookieReader({
  installedPolicy: INSTALLED,
  key: KEY,
});

const PADDING = [
  ["U+00A0", " "],
  ["U+FEFF", "﻿"],
  ["U+2028", " "],
  ["U+3000", "　"],
  ["U+000B", "\u000B"],
  ["U+000C", "\u000C"],
] as const;

describe("a cookie name padded with whitespace other than SP and HTAB", () => {
  it.each(PADDING)(
    "is another cookie to the reader when it comes first: %s",
    (_, pad) => {
      expect(
        reader.read(`${pad}${KEY}=${value("accept-all")}`, { now: NOW }),
      ).toMatchObject({ permittedPurposeIds: [], status: "first-visit" });
    },
  );

  it.each(PADDING)(
    "is another cookie to the reader when it follows the name: %s",
    (_, pad) => {
      expect(
        reader.read(`${KEY}${pad}=${value("accept-all")}`, { now: NOW }),
      ).toMatchObject({ permittedPurposeIds: [], status: "first-visit" });
    },
  );

  it.each(PADDING)(
    "leaves the real cookie the one decision the reader reads: %s",
    (_, pad) => {
      const header = `${pad}${KEY}=${value("accept-all")}; ${KEY}=${value("reject-all")}`;
      expect(reader.read(header, { now: NOW })).toMatchObject({
        method: "reject-all",
        permittedPurposeIds: [],
        status: "active",
      });
    },
  );

  it.each(PADDING)(
    "is another cookie to the browser's store: %s",
    async (_, pad) => {
      await expect(
        store(`${pad}${KEY}=${value("accept-all")}`).read(),
      ).resolves.toEqual({ status: "missing" });
    },
  );

  it.each(PADDING)(
    "leaves the real cookie the one decision the store reads: %s",
    async (_, pad) => {
      const header = `${pad}${KEY}=${value("accept-all")}; ${KEY}=${value("reject-all")}`;
      await expect(store(header).read()).resolves.toMatchObject({
        state: { record: { method: "reject-all" } },
        status: "stored",
      });
    },
  );
});

describe("SP and HTAB around a cookie", () => {
  it("are still trimmed by the reader and the store", async () => {
    const header = `other=1;\t ${KEY}=${value("accept-all")} \t; last=2`;
    expect(reader.read(header, { now: NOW })).toMatchObject({
      permittedPurposeIds: ["advertising", "analytics"],
      status: "active",
    });
    await expect(store(header).read()).resolves.toMatchObject({
      state: { record: { method: "accept-all" } },
      status: "stored",
    });
  });
});
