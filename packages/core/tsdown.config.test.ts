import { describe, expect, it } from "vitest";

import config from "./tsdown.config.js";

interface ResolverPlugin {
  readonly name: string;
  readonly resolveId: (source: string, importer: string | undefined) => unknown;
}

interface BuildConfig {
  readonly entry?: Readonly<Record<string, string>>;
  readonly minify?: unknown;
  readonly outputOptions?: { readonly comments?: unknown };
  readonly plugins?: readonly ResolverPlugin[];
}

const buildConfigs = config as unknown as readonly BuildConfig[];
const applicationConfig = buildConfigs.find(
  ({ entry }) => entry?.application === "src/application.ts",
);
const reconciliationLink = applicationConfig?.plugins?.find(
  ({ name }) => name === "externalize-application-reconciliation",
);

describe("application reconciliation build link", () => {
  it("externalizes the public product for POSIX and Windows importer paths", () => {
    expect(reconciliationLink).toBeDefined();

    for (const importer of [
      "/repo/src/application/runtime/projector.ts",
      String.raw`C:\repo\src\application\runtime\projector.ts`,
    ]) {
      expect(
        reconciliationLink?.resolveId("../../reconciliation.js", importer),
      ).toEqual({
        external: true,
        id: "@opencookie-dev/core/reconciliation",
      });
    }
  });
});

// Since 1.2.9, rolldown keeps annotation comments such as `/* @__PURE__ */` in
// minified output. Core ships minified and each entry's gzip budget counts
// them, so every minified build leaves them out, as builds before did.
describe("minified core builds", () => {
  it("leave annotation comments out of every entry", () => {
    const minified = buildConfigs.filter(({ minify }) => minify === true);

    expect(minified.length).toBeGreaterThan(0);
    for (const { outputOptions } of minified) {
      expect(outputOptions?.comments).toMatchObject({ annotation: false });
    }
  });
});
