import { describe, expect, it } from "vitest";

import {
  decisionLookup,
  findingPatternMatches,
  type Finding,
} from "./findings.js";
import {
  classifyFinding,
  emptyFindingsInventory,
  importObservedFindings,
  type ClassifyFindingRequest,
} from "./index.js";

const TAG = "https://cdn.example.test/v1/tag.js";

const REQUEST: ClassifyFindingRequest = {
  categoryIds: ["usage-data"],
  cleanup: "reblocked",
  decidedAt: "2026-09-21T12:00:00.000Z",
  disclosure: "Counts visits.",
  kind: "script",
  name: TAG,
  necessary: false,
  purposeId: "analytics",
  retention: "session",
  service: "tag",
  vendor: "example",
};

const OBSERVATION = {
  browser: "chromium",
  kind: "script",
  name: TAG,
  observedAt: "2026-09-21T10:00:00.000Z",
  source: "https://shop.example.test/",
  trigger: "page-load",
  uncertainty: "observed",
};

function decided(
  overrides: Partial<ClassifyFindingRequest> & { readonly name: string },
): Finding {
  const { kind, name, ...decision } = { ...REQUEST, ...overrides };
  return {
    classification: "classified",
    decision,
    kind,
    name,
    observations: [],
    uncertainty: "observed",
  };
}

function classify(request: Partial<ClassifyFindingRequest>) {
  const imported = importObservedFindings(emptyFindingsInventory(), [
    OBSERVATION,
  ]);
  if (!imported.ok) throw new Error("fixture import must succeed");
  return classifyFinding(imported.inventory, { ...REQUEST, ...request });
}

// Where decisions disagree, the optional one counts: a resource must not pass
// as necessary because of the order the decisions were made in.
describe("two decisions that cover one address", () => {
  const necessary = { necessary: true, purposeId: "necessary" };

  it.each(["optional first", "necessary first"])(
    "takes the optional one recorded under another kind: %s",
    (order) => {
      const findings = [
        decided({ kind: "script", name: TAG }),
        decided({ kind: "iframe", name: TAG, ...necessary }),
      ];
      if (order === "necessary first") findings.reverse();

      const found = decisionLookup(findings)("network-destination", TAG);
      expect(found?.decision?.necessary).toBe(false);
    },
  );

  it.each(["optional first", "necessary first"])(
    "takes the optional one of two patterns: %s",
    (order) => {
      const findings = [
        decided({
          matchPattern: "https://cdn.example.test/*/tag.js",
          name: "https://cdn.example.test/v1/tag.js",
        }),
        decided({
          matchPattern: "https://cdn.example.test/v*/tag.js",
          name: "https://cdn.example.test/v2/tag.js",
          ...necessary,
        }),
      ];
      if (order === "necessary first") findings.reverse();

      const found = decisionLookup(findings)(
        "script",
        "https://cdn.example.test/v3/tag.js",
      );
      expect(found?.decision?.necessary).toBe(false);
    },
  );

  it("takes a necessary pattern when no optional one covers the address", () => {
    const finding = decided({
      matchPattern: "https://cdn.example.test/*/tag.js",
      name: TAG,
      ...necessary,
    });

    expect(
      decisionLookup([finding])("script", "https://cdn.example.test/v3/tag.js"),
    ).toBe(finding);
  });
});

describe("an address pattern", () => {
  const pattern = "https://cdn.example.test/include/*/loader.js";

  it.each([
    ["another origin", "https://evil.example.test/include/v1/loader.js"],
    ["a shorter path", "https://cdn.example.test/include/v1"],
    ["a longer path", "https://cdn.example.test/include/v1/loader.js/more"],
    ["a name that is no address", "include/v1/loader.js"],
  ])("does not cover %s", (_label, address) => {
    expect(findingPatternMatches(pattern, address)).toBe(false);
  });

  it("covers the address whose one segment varies", () => {
    expect(
      findingPatternMatches(
        pattern,
        "https://cdn.example.test/include/v9/loader.js",
      ),
    ).toBe(true);
  });

  it.each([
    "https://cdn.example.test/",
    "https://cdn.example.test/*",
    "https://cdn.example.test/*/**/",
  ])("is refused when it would cover a whole site: %s", (matchPattern) => {
    expect(classify({ matchPattern })).toEqual({
      issue: {
        kind: "invalid-pattern",
        pattern: matchPattern,
        reason: "at least one path segment must be literal",
      },
      ok: false,
    });
  });

  it("is refused when it does not cover the finding it decides", () => {
    expect(classify({ matchPattern: pattern })).toEqual({
      issue: {
        kind: "invalid-pattern",
        pattern,
        reason: "it does not cover the finding it decides",
      },
      ok: false,
    });
  });
});

describe("a decision that is refused or stored", () => {
  it("says that the purpose is blank", () => {
    expect(classify({ purposeId: "  " })).toEqual({
      issue: { kind: "blank-purpose" },
      ok: false,
    });
  });

  // A caller without types can leave a field out.
  it("says which field is not text", () => {
    const vendor = undefined as unknown as string;

    expect(classify({ vendor })).toEqual({
      issue: { kind: "blank-vendor" },
      ok: false,
    });
  });

  it("holds no pattern when none was given", () => {
    const result = classify({});

    if (!result.ok) throw new Error("classify must succeed");
    expect(result.inventory.findings[0]?.decision).not.toHaveProperty(
      "matchPattern",
    );
  });
});

describe("an imported observation", () => {
  it.each([
    ["a list", []],
    ["empty", null],
  ])("is refused as a whole when it is %s", (_label, raw) => {
    expect(importObservedFindings(emptyFindingsInventory(), [raw])).toEqual({
      issue: { field: "observation", kind: "malformed-observation" },
      ok: false,
    });
  });

  it("loses the query string of an http address too", () => {
    const imported = importObservedFindings(emptyFindingsInventory(), [
      { ...OBSERVATION, name: "http://cdn.example.test/tag.js?visitor=1" },
    ]);

    if (!imported.ok) throw new Error("import must succeed");
    expect(imported.inventory.findings[0]?.name).toBe(
      "http://cdn.example.test/tag.js",
    );
  });
});
