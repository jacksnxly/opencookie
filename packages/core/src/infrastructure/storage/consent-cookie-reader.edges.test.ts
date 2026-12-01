import { describe, expect, it } from "vitest";

import {
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
} from "../../domain.js";
import {
  createConsentCookieReader,
  type ConsentCookieReadOptions,
  type InstalledOpenCookiePolicy,
} from "../../server.js";
import { candidates } from "./cookie-header.js";

const NOW = 1_800_000_000_000;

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

function installedFrom(policy: PolicyDefinition): InstalledOpenCookiePolicy {
  const defined = definePolicy(policy);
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
    policy,
    policyVersion: "policy-1",
  };
}

const INSTALLED = installedFrom(POLICY);

const VALUE = encodeURIComponent(
  JSON.stringify({
    record: {
      catalogueDigest: INSTALLED.catalogueDigest,
      decidedAt: NOW - 1000,
      decisionSurfaceDigest: INSTALLED.decisionSurfaceDigest,
      decisions: { advertising: "granted", analytics: "granted" },
      expiresAt: NOW + 86_400_000,
      method: "accept-all",
      policyVersion: "policy-1",
      recordId: "record-1",
      revision: 1,
    },
    schemaVersion: 1,
  }),
);

describe("finding the decision in a Cookie header", () => {
  it.each([
    ["opencookie-consent=x", ["x"]],
    ["a=1;opencookie-consent=x;  b=2", ["x"]],
    ["\topencookie-consent=x\t", ["x"]],
    ["opencookie-consent=a=b", ["a=b"]],
    ['opencookie-consent="x"', ['"x"']],
    ["opencookie-consent2=x; xopencookie-consent=y", []],
    ["opencookie-consent = x", []],
    ["opencookie-consent", []],
    [";", []],
    ["; ;", []],
    ["", []],
    ["opencookie-consent=x; opencookie-consent=y", ["x", "y"]],
  ])("reads %j as %j", (header, values) => {
    expect(candidates(header, "opencookie-consent")).toEqual(values);
  });
});

describe("reading an unusual header", () => {
  const reader = createConsentCookieReader({ installedPolicy: INSTALLED });
  const read = (header: unknown) => reader.read(header as string, { now: NOW });

  it("reads the decision between spaces and other cookies", () => {
    expect(read(`  theme=dark;opencookie-consent=${VALUE}  ;lang=de`)).toEqual(
      expect.objectContaining({ status: "active" }),
    );
  });

  it.each([";", "; ;", `opencookie-consent2=${VALUE}`, 42, {}, ["x=1"]])(
    "finds no decision in %j",
    (header) => {
      expect(read(header)).toEqual({
        permittedPurposeIds: [],
        prompt: true,
        status: "first-visit",
      });
    },
  );

  it.each([`opencookie-consent="${VALUE}"`, `opencookie-consent=${VALUE}=x`])(
    "fails closed on a value the browser never writes: %s",
    (header) => {
      expect(read(header)).toEqual({
        permittedPurposeIds: [],
        prompt: true,
        reason: "malformed-json",
        status: "invalid",
      });
    },
  );

  it("freezes every result and its purposes", () => {
    for (const header of [
      undefined,
      `opencookie-consent=${VALUE}`,
      "opencookie-consent=x",
    ]) {
      const result = read(header);
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.permittedPurposeIds)).toBe(true);
    }
    expect(Object.isFrozen(reader)).toBe(true);
  });

  it("refuses unreadable read options", () => {
    const throwing = Object.defineProperty({}, "now", {
      get() {
        throw new Error("unreadable");
      },
    });
    for (const options of [undefined, null, {}, throwing]) {
      expect(() =>
        reader.read(
          `opencookie-consent=${VALUE}`,
          options as ConsentCookieReadOptions,
        ),
      ).toThrow(new TypeError("now must be a finite safe integer."));
    }
  });
});

describe("creating a reader from unusual options", () => {
  const create = (options: unknown) => () =>
    createConsentCookieReader(options as never);

  it.each([undefined, null, {}, { installedPolicy: "policy.json" }])(
    "refuses %j as having no installed policy",
    (options) => {
      expect(create(options)).toThrow(
        new TypeError("The installed OpenCookie policy is invalid."),
      );
    },
  );

  it("refuses an installed policy read through an accessor", () => {
    const installedPolicy = Object.defineProperty({ ...INSTALLED }, "policy", {
      enumerable: true,
      get: () => POLICY,
    });
    expect(create({ installedPolicy })).toThrow(
      new TypeError("The installed OpenCookie policy is invalid."),
    );
  });

  it("refuses a blank version or revision, as the browser does", () => {
    expect(
      create({ installedPolicy: { ...INSTALLED, policyVersion: " " } }),
    ).toThrow(new TypeError("Policy version cannot be blank."));
    expect(
      create({ installedPolicy: { ...INSTALLED, catalogueRevision: "" } }),
    ).toThrow(new TypeError("Catalogue revision cannot be blank."));
  });

  it("refuses a policy without purposes even when its digests derive", () => {
    expect(
      create({ installedPolicy: installedFrom({ purposes: [] }) }),
    ).toThrow(new TypeError("The installed OpenCookie policy is invalid."));
  });

  it.each([null, 42, ["opencookie-consent"]])("refuses the key %j", (key) => {
    expect(create({ installedPolicy: INSTALLED, key })).toThrow(
      new TypeError("Cookie key must be a valid HTTP cookie name."),
    );
  });

  it.each([
    [null, "globalPrivacyControl.purposeIds must list at least one purpose."],
    [{}, "globalPrivacyControl.purposeIds must list at least one purpose."],
    [
      { purposeIds: "advertising" },
      "globalPrivacyControl.purposeIds must list at least one purpose.",
    ],
    [
      { purposeIds: ["advertising", " "] },
      "globalPrivacyControl.purposeIds must contain non-blank purpose ids.",
    ],
    [
      { purposeIds: ["Advertising"] },
      "globalPrivacyControl.purposeIds must name purposes of the policy.",
    ],
  ])("refuses Global Privacy Control %j", (globalPrivacyControl, message) => {
    expect(
      create({ globalPrivacyControl, installedPolicy: INSTALLED }),
    ).toThrow(new TypeError(message));
  });

  it("keeps the purposes it was given, whatever the caller changes later", () => {
    const purposeIds = ["advertising"];
    const reader = createConsentCookieReader({
      globalPrivacyControl: { purposeIds },
      installedPolicy: INSTALLED,
    });
    purposeIds[0] = "analytics";

    expect(
      reader.read(`opencookie-consent=${VALUE}`, { now: NOW, secGpc: "1" }),
    ).toEqual(expect.objectContaining({ permittedPurposeIds: ["analytics"] }));
  });
});
