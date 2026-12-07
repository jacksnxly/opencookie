import { describe, expect, it } from "vitest";

import config from "./tsdown.config.js";

interface ResolverPlugin {
  readonly name: string;
  readonly resolveId: (source: string, importer: string | undefined) => unknown;
}

interface BuildConfig {
  readonly inputOptions?: (
    options: { readonly plugins?: readonly unknown[] },
    format: string,
    context: { readonly cjsDts: boolean },
  ) => { readonly plugins?: readonly unknown[] };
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

describe("defined policy build link", () => {
  const linked = ["domain", "application", "reconciliation", "auto"];
  const buildFor = (name: string) =>
    buildConfigs.find(({ entry }) => entry !== undefined && name in entry);
  const link = (build: BuildConfig | undefined) =>
    build?.plugins?.find(({ name }) => name === "externalize-defined-policy");

  it("externalizes the brand's module for POSIX and Windows importer paths", () => {
    for (const importer of [
      "/repo/src/domain/policy-catalogue/index.ts",
      String.raw`C:\repo\src\domain\policy-catalogue\index.ts`,
    ]) {
      expect(
        link(buildFor("auto"))?.resolveId("./defined-policy.js", importer),
      ).toEqual({ external: true, id: "@opencookie-dev/core" });
    }
    expect(
      link(buildFor("auto"))?.resolveId("./define-policy.js", "/repo/src/x.ts"),
    ).toBeUndefined();
  });

  it("links the domain, application, reconciliation and auto builds", () => {
    for (const name of linked) {
      expect(link(buildFor(name)), name).toBeDefined();
    }
  });

  it("leaves the index build, which declares the brand, without a link", () => {
    expect(buildFor("index")).toBeDefined();
    expect(link(buildFor("index"))).toBeUndefined();
    expect(buildFor("index")?.inputOptions).toBeUndefined();
  });

  // tsdown leaves a build's own plugins out of the pass that writes the .d.cts
  // files: a link the build carries but does not hand on leaves the CommonJS
  // declarations with their own copy of what it links.
  it("hands each build's own links to the pass that writes the .d.cts files", () => {
    for (const name of linked) {
      const build = buildFor(name);
      const handed = build?.inputOptions?.({ plugins: [] }, "cjs", {
        cjsDts: true,
      }).plugins as readonly ResolverPlugin[] | undefined;
      expect(
        handed?.map(({ name: pluginName }) => pluginName),
        name,
      ).toEqual(build?.plugins?.map(({ name: pluginName }) => pluginName));
      expect(handed, name).toEqual(build?.plugins);
      expect(
        build?.inputOptions?.({ plugins: [] }, "cjs", { cjsDts: false })
          .plugins,
      ).toEqual([]);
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
