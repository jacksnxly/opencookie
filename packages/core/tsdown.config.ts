import { defineConfig, type UserConfig } from "tsdown";

const shared = {
  dts: true,
  fixedExtension: false,
  format: ["esm", "cjs"] as const,
  hash: false,
  minify: true,
  // rolldown keeps annotation comments in minified output since 1.2.9; core's
  // entries ship without them, as they did before.
  outputOptions: { comments: { annotation: false, jsdoc: false, legal: true } },
  platform: "neutral" as const,
  sourcemap: true,
  target: "es2022",
};

const applicationReconciliationLink = {
  name: "externalize-application-reconciliation",
  resolveId(source: string, importer: string | undefined) {
    const normalizedImporter = importer?.replaceAll("\\", "/");
    if (
      (source === "../../reconciliation.js" ||
        source === "../../reconciliation/contract.js") &&
      normalizedImporter?.includes("/src/application/runtime/") === true
    ) {
      return {
        external: true,
        id: "@opencookie-dev/core/reconciliation",
      };
    }
    return undefined;
  },
};

// `DefinedPolicy` carries a `unique symbol` brand, and every declaration file
// that bundles its own copy makes a second, incompatible type. The root entry
// declares it once and every other entry reads it from there.
const definedPolicyLink = {
  name: "externalize-defined-policy",
  resolveId(source: string, importer: string | undefined) {
    const normalizedImporter = importer?.replaceAll("\\", "/");
    if (
      source === "./defined-policy.js" &&
      normalizedImporter?.includes("/src/domain/policy-catalogue/") === true
    ) {
      return {
        external: true,
        id: "@opencookie-dev/core",
      };
    }
    return undefined;
  },
};

// tsdown leaves a build's own plugins out of the extra pass that writes the
// .d.cts files, so each build hands its links to that pass here as well.
const handLinksToCjsDeclarations =
  (
    ...links: readonly (typeof definedPolicyLink)[]
  ): Extract<
    NonNullable<UserConfig["inputOptions"]>,
    (...args: never[]) => unknown
  > =>
  (options, _format, { cjsDts }) => {
    if (!cjsDts) return options;
    const plugins = Array.isArray(options.plugins) ? options.plugins : [];
    return { ...options, plugins: [...plugins, ...links] };
  };

const inputOptionsWithDefinedPolicyLink =
  handLinksToCjsDeclarations(definedPolicyLink);

export default defineConfig([
  {
    ...shared,
    clean: true,
    entry: { index: "src/index.ts" },
  },
  {
    ...shared,
    clean: false,
    entry: { domain: "src/domain.ts" },
    inputOptions: inputOptionsWithDefinedPolicyLink,
    plugins: [definedPolicyLink],
  },
  {
    ...shared,
    clean: false,
    deps: {
      onlyImport: ["@opencookie-dev/core"],
    },
    entry: { application: "src/application.ts" },
    inputOptions: handLinksToCjsDeclarations(
      applicationReconciliationLink,
      definedPolicyLink,
    ),
    plugins: [applicationReconciliationLink, definedPolicyLink],
  },
  {
    ...shared,
    clean: false,
    entry: { reconciliation: "src/reconciliation.ts" },
    inputOptions: inputOptionsWithDefinedPolicyLink,
    plugins: [definedPolicyLink],
  },
  {
    ...shared,
    clean: false,
    entry: { infrastructure: "src/infrastructure.ts" },
  },
  {
    ...shared,
    clean: false,
    entry: { auto: "src/auto.ts" },
    inputOptions: inputOptionsWithDefinedPolicyLink,
    plugins: [definedPolicyLink],
  },
  {
    ...shared,
    clean: false,
    entry: { server: "src/server.ts" },
  },
]);
