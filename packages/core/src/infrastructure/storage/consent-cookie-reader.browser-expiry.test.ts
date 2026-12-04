import { describe, expect, it, vi } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain.js";
import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createOpenCookie,
} from "../../index.js";
import { createConsentCookieReader } from "../../server.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { createCookieDecisionStore } from "../index.js";

// A visitor's clock runs 30 days ahead of the server's. Once the browser
// reads its decision as expired, it removes the decision cookie, so the
// server stops permitting then instead of 30 days later.

const SERVER_NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const AHEAD = 30 * DAY;
const DURATION = 180 * DAY;

function policy() {
  const definition = completeTestPolicyDefinition({
    purposes: [{ id: "analytics" }],
  });
  const defined = definePolicy(definition);
  if (!defined.ok) throw new Error("Policy must be valid.");
  const resources = defineResourcePolicy({
    policy: defined.policy,
    resources: [],
    services: [],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  const policySnapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: defined.policy,
    policyVersion: "policy-1",
  });
  return {
    installed: {
      catalogueDigest: policySnapshot.catalogueDigest,
      catalogueRevision: "catalogue-1",
      decisionSurfaceDigest: policySnapshot.decisionSurfaceDigest,
      policy: definition,
      policyVersion: "policy-1",
    },
    policySnapshot,
    resourcePolicy: resources.resourcePolicy,
  };
}

/** One host's cookies, as document.cookie: Max-Age=0 deletes, anything else sets. */
function cookieJar() {
  const cookies = new Map<string, string>();
  const header = () =>
    [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  return {
    header,
    jar: {
      read: header,
      write: (serialized: string) => {
        const [pair = "", ...attributes] = serialized
          .split(";")
          .map((part) => part.trim());
        const name = pair.slice(0, pair.indexOf("="));
        if (attributes.some((part) => part.toLowerCase() === "max-age=0")) {
          cookies.delete(name);
        } else {
          cookies.set(name, pair.slice(pair.indexOf("=") + 1));
        }
      },
    },
  };
}

/** The browser runtime on a device whose clock reads `deviceNow`. */
function browser(jar: ReturnType<typeof cookieJar>["jar"], deviceNow: number) {
  const { policySnapshot, resourcePolicy } = policy();
  let sequence = 0;
  return createOpenCookie({
    consentDurationMs: DURATION,
    idGenerator: (kind) => `${kind}-${String((sequence += 1))}`,
    now: () => deviceNow,
    policySnapshot,
    resourcePolicy,
    store: createCookieDecisionStore({
      hostname: "example.com",
      jar,
      key: "opencookie-consent",
      maxAgeSeconds: DURATION / 1_000,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    }),
  });
}

describe("a visitor whose clock runs 30 days ahead of the server's", () => {
  const reader = createConsentCookieReader({
    installedPolicy: policy().installed,
  });

  it("stops the server permitting once the browser reads the decision as expired", async () => {
    const cookies = cookieJar();
    // Accepted 180 days ago by the server's clock, which the device reads as
    // 150 days ago.
    const first = browser(cookies.jar, SERVER_NOW - DURATION + AHEAD);
    await first.initialize();
    expect((await first.acceptAll()).outcome).toBe("committed");
    expect(
      reader.read(cookies.header(), { now: SERVER_NOW - DAY }),
    ).toMatchObject({ permittedPurposeIds: ["analytics"], status: "active" });

    // Now: the device reads the decision as expired; the server's clock is
    // still 30 days short of its expiresAt.
    const later = browser(cookies.jar, SERVER_NOW + AHEAD);
    await later.initialize();
    expect(later.getSnapshot().runtime.consentEvaluation.status).toBe(
      "expired",
    );
    await vi.waitFor(() => {
      expect(cookies.header()).toBe("");
    });

    expect(reader.read(cookies.header(), { now: SERVER_NOW })).toMatchObject({
      permittedPurposeIds: [],
      status: "first-visit",
    });
  });
});
