import { resolve } from "node:path";
import { createHash } from "node:crypto";

import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";
import ts from "typescript";

import {
  CliConflictError,
  buildInstallCommand,
  initializeProject,
  planInitialization,
  type CliPorts,
  type FileSystemPort,
} from "./index.js";
import { PUBLISHED_LOADERS } from "./published-loaders.js";

function packageJson(dependencies: Readonly<Record<string, string>>): string {
  return JSON.stringify({ dependencies });
}

function sha384Integrity(content: string): `sha384-${string}` {
  return `sha384-${createHash("sha384")
    .update(content, "utf8")
    .digest("base64")}`;
}

const reactEntrypoint = `import { createRoot } from "react-dom/client";
import App from "./App.tsx";

createRoot(document.getElementById("root")!).render(<App />);
`;

const vueEntrypoint = `import { createApp } from "vue";
import App from "./App.vue";

createApp(App).mount("#app");
`;

function memoryPorts(initial: Readonly<Record<string, string>>): {
  readonly commands: {
    args: readonly string[];
    command: string;
    cwd: string;
  }[];
  readonly files: Map<string, string>;
  readonly ports: CliPorts;
} {
  const files = new Map(Object.entries(initial));
  const commands: { args: readonly string[]; command: string; cwd: string }[] =
    [];
  const fileSystem: FileSystemPort = {
    exists: (path) => Promise.resolve(files.has(path)),
    mkdir: () => Promise.resolve(),
    readBytes: (path) => Promise.resolve(Buffer.from(files.get(path) ?? "")),
    readFile: (path) => {
      const value = files.get(path);
      if (value === undefined) throw new Error(`Missing test file: ${path}`);
      return Promise.resolve(value);
    },
    replaceFile: (path, expected, content) => {
      if (files.get(path) !== expected) {
        return Promise.reject(new Error(`Concurrent test edit: ${path}`));
      }
      files.set(path, content);
      return Promise.resolve();
    },
    withLock: (_path, operation) => operation(),
    writeFile: (path, content) => {
      files.set(path, content);
      return Promise.resolve();
    },
  };
  return {
    commands,
    files,
    ports: {
      command: {
        run: (command, args, cwd) => {
          commands.push({ args, command, cwd });
          return Promise.resolve();
        },
      },
      confirm: vi.fn(() => Promise.resolve(true)),
      fileSystem,
      writeLine: vi.fn(),
    },
  };
}

function generatedTypeScriptDiagnostics(
  files: Readonly<Record<string, string>>,
): readonly string[] {
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
  };
  const virtualFiles = new Map(
    Object.entries({
      "/app/opencookie-core.d.ts": `declare module "@opencookie-dev/core" {
  export const CONSENT_RECORD_SCHEMA_VERSION: number;
  export interface DecisionStore {
    clear(): Promise<void>;
    clearIfCurrent(...args: any[]): Promise<unknown>;
    compareAndSet(...args: any[]): Promise<unknown>;
    read(...args: any[]): Promise<unknown>;
  }
  export function createLocalStorageDecisionStore(options: unknown): DecisionStore;
  export function createOpenCookie(options: unknown): unknown;
  export function createPolicySnapshot(policy: unknown): unknown;
  export function definePolicy(input: unknown):
    | { ok: true; policy: { purposes: readonly { disclosure: string; id: string }[] } }
    | { ok: false; issues: readonly { readonly code: string; readonly path: string }[] };
  export function defineResourcePolicy(input: unknown):
    | { ok: true; resourcePolicy: unknown }
    | { ok: false; issues: readonly { readonly code: string; readonly path: string }[] };
}
`,
      "/app/opencookie-vanilla.d.ts": `declare module "@opencookie-dev/vanilla" {
  export interface OpenCookieBrowserClientPorts {
    readonly idGenerator: (kind: never) => string;
    readonly now: () => number;
    readonly reconcile: (...args: readonly unknown[]) => Promise<void>;
    readonly storage: Storage;
  }
}
`,
      ...files,
    }),
  );
  const defaultHost = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...defaultHost,
    directoryExists: (directoryName) =>
      directoryName === "/app" ||
      defaultHost.directoryExists?.(directoryName) === true,
    fileExists: (fileName) =>
      virtualFiles.has(fileName) || defaultHost.fileExists(fileName),
    getSourceFile: (fileName, languageVersion) => {
      const source =
        virtualFiles.get(fileName) ?? defaultHost.readFile(fileName);
      return source === undefined
        ? undefined
        : ts.createSourceFile(fileName, source, languageVersion, true);
    },
    readFile: (fileName) =>
      virtualFiles.get(fileName) ?? defaultHost.readFile(fileName),
  };
  const program = ts.createProgram({
    host,
    options,
    rootNames: [...virtualFiles.keys()],
  });
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    );
}

describe("buildInstallCommand", () => {
  it.each([
    ["pnpm", "pnpm", ["add", "@opencookie-dev/core", "@opencookie-dev/react"]],
    [
      "npm",
      "npm",
      ["install", "@opencookie-dev/core", "@opencookie-dev/react"],
    ],
    ["yarn", "yarn", ["add", "@opencookie-dev/core", "@opencookie-dev/react"]],
    ["bun", "bun", ["add", "@opencookie-dev/core", "@opencookie-dev/react"]],
  ] as const)("selects the %s add command", (manager, command, args) => {
    expect(
      buildInstallCommand(manager, [
        "@opencookie-dev/core",
        "@opencookie-dev/react",
      ]),
    ).toEqual({ args, command });
  });
});

describe("planInitialization", () => {
  it.each([
    [
      "react-vite",
      { react: "latest", vite: "latest" },
      "@opencookie-dev/react",
      "src/opencookie.tsx",
    ],
    [
      "vue-vite",
      { vite: "latest", vue: "latest" },
      "@opencookie-dev/vue",
      "src/opencookie.ts",
    ],
    ["nuxt", { nuxt: "^4.5.2" }, "@opencookie-dev/nuxt", "opencookie-store.ts"],
    [
      "sveltekit",
      { "@sveltejs/kit": "latest" },
      "@opencookie-dev/svelte",
      "src/lib/OpenCookieProvider.svelte",
    ],
    [
      "astro",
      { astro: "latest" },
      "@opencookie-dev/astro",
      "src/opencookie.styles.ts",
    ],
  ] as const)(
    "plans %s with its adapter and integration file",
    async (_framework, dependencies, adapter, integrationPath) => {
      const { ports, files } = memoryPorts({
        "package.json": packageJson(dependencies),
        ...(!("react" in dependencies) || !("vite" in dependencies)
          ? {}
          : { "src/main.tsx": reactEntrypoint }),
        ...(!("vue" in dependencies) || !("vite" in dependencies)
          ? {}
          : { "src/main.ts": vueEntrypoint }),
        ...(!("nuxt" in dependencies)
          ? {}
          : { "nuxt.config.ts": "export default defineNuxtConfig({});\n" }),
        ...(!("@sveltejs/kit" in dependencies)
          ? {}
          : { "svelte.config.js": "" }),
        ...(!("astro" in dependencies)
          ? {}
          : {
              "astro.config.mjs":
                'import { defineConfig } from "astro/config";\nexport default defineConfig({});\n',
            }),
      });
      const plan = await planInitialization(ports.fileSystem, "/app");
      expect(plan.packages).toContain(adapter);
      expect(
        plan.files
          .filter((file) =>
            file.content.includes(
              'import "@opencookie-dev/vanilla/templates/panel.css";',
            ),
          )
          .map((file) => file.path),
      ).toEqual([integrationPath]);
      expect(plan.files.map((file) => file.path)).toEqual(
        expect.arrayContaining([
          ".opencookie-init.json",
          "opencookie.config.ts",
          "opencookie.policy.ts",
          integrationPath,
        ]),
      );
      if (_framework === "astro")
        expect(
          plan.files.find((file) => file.path === "src/opencookie.client.ts")
            ?.content,
        ).toContain('import("./opencookie.start")');
      await initializeProject(ports, {
        projectRoot: "/app",
        yes: true,
        template: "default",
      });
      const original = new Map(files);
      const chooseTemplate = vi.fn(() => Promise.resolve("soft" as const));
      await expect(
        initializeProject(
          { ...ports, chooseTemplate },
          { projectRoot: "/app", yes: false, template: "minimal" },
        ),
      ).resolves.toMatchObject({ status: "unchanged" });
      await initializeProject(
        { ...ports, chooseTemplate },
        { projectRoot: "/app", yes: false },
      );
      expect(chooseTemplate).not.toHaveBeenCalled();
      expect(files).toEqual(original);
      expect(plan.nextSteps.join("\n")).toContain(integrationPath);
    },
  );

  it("plans correct src-relative Next integration paths for both routers", async () => {
    const app = memoryPorts({
      "package.json": packageJson({ next: "latest", react: "latest" }),
      "src/app/layout.tsx":
        "export default function Layout({ children }) { return <body>{children}</body>; }\n",
      "src/app/page.tsx": "",
    });
    const pages = memoryPorts({
      "package.json": packageJson({ next: "latest", react: "latest" }),
      "pages/index.tsx": "",
    });
    const appPlan = await planInitialization(app.ports.fileSystem, "/app");
    expect(appPlan.framework).toBe("next-app");
    expect(appPlan.files.map((file) => file.path)).toContain(
      "src/app/opencookie-provider.tsx",
    );
    const pagesPlan = await planInitialization(pages.ports.fileSystem, "/app");
    for (const plan of [appPlan, pagesPlan]) {
      const providers = plan.files.filter((file) =>
        file.content.includes("/templates/panel.css"),
      );
      expect(providers).toHaveLength(1);
      expect(providers[0]?.content).toMatch(
        /^"use client";\n\nimport "@opencookie-dev\/vanilla\/templates\/panel.css";/u,
      );
    }
    for (const fixture of [app, pages]) {
      await initializeProject(fixture.ports, {
        projectRoot: "/app",
        yes: true,
        template: "default",
      });
      const before = new Map(fixture.files);
      const chooseTemplate = vi.fn(() => Promise.resolve("panel" as const));
      await initializeProject(
        { ...fixture.ports, chooseTemplate },
        { projectRoot: "/app", yes: false },
      );
      expect(chooseTemplate).not.toHaveBeenCalled();
      expect(fixture.files).toEqual(before);
    }
    expect(pagesPlan.framework).toBe("next-pages");
    expect(pagesPlan.files.map((file) => file.path)).toContain(
      "opencookie-provider.tsx",
    );
  });

  it("keeps Next JavaScript router integrations under src", async () => {
    const manifest = packageJson({ next: "latest", react: "latest" });
    const app = memoryPorts({
      "package.json": manifest,
      "src/app/layout.js":
        "export default function Layout({ children }) { return <body>{children}</body>; }\n",
      "src/app/page.js": "",
    });
    const pages = memoryPorts({
      "package.json": manifest,
      "src/pages/_app.jsx":
        "export default function App({ Component, pageProps }) { return <Component {...pageProps} />; }\n",
    });
    const appPlan = await planInitialization(app.ports.fileSystem, "/app");
    const pagesPlan = await planInitialization(pages.ports.fileSystem, "/app");
    expect(appPlan.files.map((file) => file.path)).toContain(
      "src/app/opencookie-provider.tsx",
    );
    expect(pagesPlan.files.map((file) => file.path)).toContain(
      "src/opencookie-provider.tsx",
    );
  });

  it("uses extensionless local imports in Next source files", async () => {
    const manifest = packageJson({ next: "latest", react: "latest" });
    const app = memoryPorts({
      "package.json": manifest,
      "src/app/layout.tsx":
        "export default function Layout({ children }) { return <body>{children}</body>; }\n",
      "src/app/page.tsx": "",
    });
    const pages = memoryPorts({
      "package.json": manifest,
      "src/pages/_app.tsx":
        "export default function App({ Component, pageProps }) { return <Component {...pageProps} />; }\n",
    });

    const appPlan = await planInitialization(app.ports.fileSystem, "/app");
    const pagesPlan = await planInitialization(pages.ports.fileSystem, "/app");
    const appProvider = appPlan.files.find(
      ({ path }) => path === "src/app/opencookie-provider.tsx",
    );
    const pagesProvider = pagesPlan.files.find(
      ({ path }) => path === "src/opencookie-provider.tsx",
    );
    const appConfig = appPlan.files.find(
      ({ path }) => path === "opencookie.config.ts",
    );
    const pagesConfig = pagesPlan.files.find(
      ({ path }) => path === "opencookie.config.ts",
    );

    expect(appPlan.edits[0]?.content).toContain(
      'from "./opencookie-provider";',
    );
    expect(pagesPlan.edits[0]?.content).toContain(
      'from "../opencookie-provider";',
    );
    expect(appProvider?.content).toContain('from "../../opencookie.config";');
    expect(pagesProvider?.content).toContain('from "../opencookie.config";');
    expect(appConfig?.content).toContain('from "./opencookie.policy";');
    expect(pagesConfig?.content).toContain('from "./opencookie.policy";');
    for (const source of [
      appPlan.edits[0]?.content,
      pagesPlan.edits[0]?.content,
      appProvider?.content,
      pagesProvider?.content,
      appConfig?.content,
      pagesConfig?.content,
    ]) {
      expect(source).not.toMatch(
        /opencookie-(?:provider|config)[.]js|opencookie[.]policy[.]js/u,
      );
    }
  });

  it("keeps Next Pages support modules outside the route directory", async () => {
    const manifest = packageJson({ next: "latest", react: "latest" });
    const root = memoryPorts({
      "package.json": manifest,
      "pages/_app.tsx":
        "export default function App({ Component, pageProps }) { return <Component {...pageProps} />; }\n",
    });
    const source = memoryPorts({
      "package.json": manifest,
      "src/pages/_app.tsx":
        "export default function App({ Component, pageProps }) { return <Component {...pageProps} />; }\n",
    });

    const rootPlan = await planInitialization(root.ports.fileSystem, "/app");
    const sourcePlan = await planInitialization(
      source.ports.fileSystem,
      "/app",
    );
    expect(rootPlan.files.map(({ path }) => path)).toContain(
      "opencookie-provider.tsx",
    );
    expect(sourcePlan.files.map(({ path }) => path)).toContain(
      "src/opencookie-provider.tsx",
    );
    for (const plan of [rootPlan, sourcePlan]) {
      expect(plan.files.map(({ path }) => path)).not.toEqual(
        expect.arrayContaining([
          "pages/opencookie-provider.tsx",
          "src/pages/opencookie-provider.tsx",
        ]),
      );
      expect(plan.edits[0]?.content).toContain(
        'from "../opencookie-provider";',
      );
    }
  });

  it("plans the no-install CDN path and inert demo for plain HTML", async () => {
    const { ports } = memoryPorts({
      "index.html": "<!doctype html><html><body></body></html>\n",
    });
    const plan = await planInitialization(ports.fileSystem, "/site", {
      template: "default",
    });
    expect(plan.framework).toBe("plain-html");
    expect(plan.installCommand).toBeUndefined();
    expect(plan.packages).toEqual(["@opencookie-dev/vanilla"]);
    expect(
      plan.files.find((file) => file.path === ".opencookie/snippet.html")
        ?.content,
    ).toBe(
      '<script defer src="https://cdn.jsdelivr.net/npm/@opencookie-dev/vanilla@0.8.0/dist/auto.iife.js" integrity="sha384-SeTAY5ZpQt/m8ioqivsLNFW9sJSwARV7RZhTCgV9ltVhS0pVGbfO0BF2RPk0ghni" crossorigin="anonymous" data-oc-policy-version="policy-1" data-oc-storage-key="opencookie.consent" data-oc-purpose-id="analytics" data-oc-purpose-label="Analytics" data-oc-purpose-description="Understand aggregate site usage."></script>\n<script type="text/plain" data-src="/opencookie-demo.js" data-oc-resource="opencookie-demo-script" data-oc-category="analytics"></script>\n',
    );
    expect(plan.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "opencookie-demo.js" }),
      ]),
    );
    expect(plan.files.map((file) => file.path)).not.toEqual(
      expect.arrayContaining([
        ".opencookie/init.js",
        "opencookie.config.ts",
        "opencookie.policy.ts",
      ]),
    );
  });

  it("plans an integrity-bound same-origin bundle for self-hosted plain HTML", async () => {
    const { ports } = memoryPorts({
      "index.html": "<!doctype html><html><body></body></html>\n",
    });
    const bundle = "globalThis.__openCookieSelfHost = true;\n";
    const integrity = sha384Integrity(bundle);
    const plan = await planInitialization(ports.fileSystem, "/site", {
      loadVanillaBrowserAsset: () =>
        Promise.resolve({
          content: bundle,
          loadStylesheet: () => Promise.resolve("panel"),
          integrity,
        }),
      selfHost: true,
    });

    expect(plan.installCommand).toBeUndefined();
    expect(plan.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          content: bundle,
          path: "vendor/opencookie/auto.iife.js",
        }),
        expect.objectContaining({ path: "opencookie-demo.js" }),
      ]),
    );
    const snippet =
      plan.files.find(({ path }) => path === ".opencookie/snippet.html")
        ?.content ?? "";
    expect(snippet).toContain('src="/vendor/opencookie/auto.iife.js"');
    expect(snippet).toContain(`integrity="${integrity}"`);
    expect(snippet).toContain('data-src="/opencookie-demo.js"');
    expect(snippet).not.toContain("cdn.jsdelivr.net");
    expect(plan.edits[0]?.content).toContain(snippet.trim());
    expect(plan.nextSteps.join("\n")).toMatch(/same-origin|self-host/iu);
  });

  it("rejects missing, malformed, or mismatched installed assets before planning self-hosted plain HTML", async () => {
    const plain = memoryPorts({
      "index.html": "<!doctype html><html><body></body></html>\n",
    });
    await expect(
      planInitialization(plain.ports.fileSystem, "/site", { selfHost: true }),
    ).rejects.toThrow(/installed vanilla browser asset/iu);
    await expect(
      planInitialization(plain.ports.fileSystem, "/site", {
        loadVanillaBrowserAsset: () =>
          Promise.resolve({ content: "bundle", integrity: "sha384-short" }),
        selfHost: true,
      }),
    ).rejects.toThrow(/browser asset is invalid/iu);
    await expect(
      planInitialization(plain.ports.fileSystem, "/site", {
        loadVanillaBrowserAsset: () =>
          Promise.resolve({
            content: "bundle",
            integrity: `sha384-${"A".repeat(64)}`,
          }),
        selfHost: true,
      }),
    ).rejects.toThrow(/integrity does not match/iu);
    await expect(
      planInitialization(plain.ports.fileSystem, "/site", {
        loadVanillaBrowserAsset: () =>
          Promise.resolve({
            content: "",
            integrity: `sha384-${"A".repeat(64)}`,
          }),
        selfHost: true,
      }),
    ).rejects.toThrow(/browser asset is invalid/iu);
  });

  it("rejects the plain-only self-host flag for module applications", async () => {
    const react = memoryPorts({
      "package.json": packageJson({ react: "latest", vite: "latest" }),
      "src/main.tsx": reactEntrypoint,
    });
    await expect(
      planInitialization(react.ports.fileSystem, "/app", {
        loadVanillaBrowserAsset: () =>
          Promise.resolve({ content: "bundle", integrity: "sha384-test" }),
        selfHost: true,
      }),
    ).rejects.toThrow(/plain HTML/u);
  });

  it("keeps required processing out of the rejectable starter purpose set", async () => {
    const react = memoryPorts({
      "package.json": packageJson({ react: "latest", vite: "latest" }),
      "src/main.tsx": reactEntrypoint,
    });
    const plain = memoryPorts({
      "index.html": "<!doctype html><html><body></body></html>\n",
    });
    for (const plan of [
      await planInitialization(react.ports.fileSystem, "/app"),
      await planInitialization(plain.ports.fileSystem, "/site"),
    ]) {
      const generated = plan.files.map((file) => file.content).join("\n");
      expect(generated).toContain("analytics");
      expect(generated).not.toContain('id: "essential"');
      expect(generated).not.toContain("required: true");
    }
  });

  it("emits the current policy snapshot as policy history", async () => {
    const react = memoryPorts({
      "package.json": packageJson({ react: "latest", vite: "latest" }),
      "src/main.tsx": reactEntrypoint,
    });
    const plan = await planInitialization(react.ports.fileSystem, "/app");
    const generatedConfig =
      plan.files.find(({ path }) => path === "opencookie.config.ts")?.content ??
      "";

    expect(generatedConfig).toContain("policyHistory: [policySnapshot],");
  });

  it("emits domain-owned presentation grouping in module starters", async () => {
    const react = memoryPorts({
      "package.json": packageJson({ react: "latest", vite: "latest" }),
      "src/main.tsx": reactEntrypoint,
    });
    const plan = await planInitialization(react.ports.fileSystem, "/app");
    const generatedPolicy =
      plan.files.find(({ path }) => path === "opencookie.policy.ts")?.content ??
      "";

    expect(generatedPolicy).toContain(
      'categories: [\n    { id: "optional", purposeIds: ["analytics"] },\n  ],',
    );
    expect(generatedPolicy).toContain(
      'presentationRootCategoryIds: ["optional"],',
    );
  });

  // This one runs a real strict TypeScript compile over the generated files.
  // It takes 212 ms on its own and 712 ms under coverage, so the default five
  // seconds is not tight; it has timed out only when the whole suite is
  // competing for the machine, which has happened twice under the aggregate
  // gate. The allowance absorbs that contention. It is not a time budget:
  // nothing here measures speed, and a real slowdown would show up in the
  // performance gate rather than here.
  it("emits a starter policy and config that pass strict TypeScript", async () => {
    const react = memoryPorts({
      "package.json": packageJson({ react: "latest", vite: "latest" }),
      "src/main.tsx": reactEntrypoint,
    });
    const plan = await planInitialization(react.ports.fileSystem, "/app");
    const generated = new Map(
      plan.files.map(({ content, path }) => [`/app/${path}`, content]),
    );
    const generatedPolicy = generated.get("/app/opencookie.policy.ts") ?? "";
    const generatedConfig = generated.get("/app/opencookie.config.ts") ?? "";
    for (const requiredDeclaration of [
      "dataCategoryIds",
      "disclosure",
      "operationIds",
      "providerIds",
      "recipientIds",
      "retentionIds",
    ]) {
      expect(generatedPolicy).toContain(requiredDeclaration);
    }
    expect(generatedPolicy).toContain("export const consentDurationMs");
    expect(generatedPolicy).toContain('label: "Analytics"');
    expect(generatedPolicy).toContain("duration-${consentDurationMs}-ms");
    expect(generatedPolicy).not.toContain("180-days");
    expect(generatedConfig).toContain("consentDurationMs,");
    expect(generatedConfig).not.toContain("openCookiePurposes");
    expect(generatedConfig).not.toContain("180 * 24 * 60 * 60 * 1000");

    expect(
      generatedTypeScriptDiagnostics({
        "/app/opencookie.config.ts":
          generated.get("/app/opencookie.config.ts") ?? "",
        "/app/opencookie.policy.ts":
          generated.get("/app/opencookie.policy.ts") ?? "",
        "/app/opencookie.policy.d.ts":
          "export const openCookiePolicy: { purposes: readonly { disclosure: string; id: string }[] };\n",
      }),
    ).toEqual([]);
  }, 120_000);
});

describe("initializeProject", () => {
  const reactFixture = {
    "package.json": packageJson({ react: "latest", vite: "latest" }),
    "pnpm-lock.yaml": "",
    "src/main.tsx": reactEntrypoint,
  };

  it("uses --yes without prompting, installs once, writes files, and prints deterministic next steps", async () => {
    const fixture = memoryPorts(reactFixture);
    const result = await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });
    expect(result.status).toBe("initialized");
    expect(fixture.ports.confirm).not.toHaveBeenCalled();
    expect(fixture.commands).toEqual([
      {
        args: [
          "add",
          "@opencookie-dev/core",
          "@opencookie-dev/react",
          "@opencookie-dev/vanilla",
        ],
        command: "pnpm",
        cwd: "/app",
      },
    ]);
    expect(fixture.files.has("opencookie.config.ts")).toBe(true);
    expect(fixture.ports.writeLine).toHaveBeenCalledWith(
      "OpenCookie initialized for React with Vite.",
    );
  });

  it("asks before changing an app when --yes is absent and can cancel cleanly", async () => {
    const fixture = memoryPorts(reactFixture);
    vi.mocked(fixture.ports.confirm).mockResolvedValue(false);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: false }),
    ).resolves.toEqual({ status: "cancelled" });
    expect(fixture.commands).toHaveLength(0);
    expect(fixture.files.has("opencookie.config.ts")).toBe(false);
  });

  // @covers PP-30 REQ-DIAGNOSTIC-DX / TEST-DX-INIT-IDEMPOTENT: a repeated
  // noninteractive init is a no-op rather than a hidden rewrite.
  it("is idempotent and performs no command or write on a second run", async () => {
    const fixture = memoryPorts(reactFixture);
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    const writesAfterFirstRun = fixture.files.size;
    const second = await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });
    expect(second).toEqual({ framework: "react-vite", status: "unchanged" });
    expect(fixture.commands).toHaveLength(1);
    expect(fixture.files.size).toBe(writesAfterFirstRun);
  });

  // The next steps tell the operator to replace the starter policy, and policy
  // install rewrites that module. Neither makes the project uninitialized, so
  // running init again must leave their files alone rather than refuse.
  it("stays a no-op after the operator changes files it generated", async () => {
    const fixture = memoryPorts(reactFixture);
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    const installed =
      "// Generated by opencookie policy install from publication p1.\n";
    fixture.files.set("opencookie.policy.ts", installed);
    fixture.files.set(
      "opencookie.config.ts",
      `${fixture.files.get("opencookie.config.ts") ?? ""}// edited\n`,
    );

    const second = await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });

    expect(second).toEqual({ framework: "react-vite", status: "unchanged" });
    expect(fixture.files.get("opencookie.policy.ts")).toBe(installed);
    expect(fixture.files.get("opencookie.config.ts")).toContain("// edited");
    expect(fixture.commands).toHaveLength(1);
  });

  // A write can fail halfway, for example in a read-only directory. The error
  // must say what was already written, and the record that marks a project as
  // initialized must not claim a run that did not finish.
  it("names the files it wrote when a later write fails, and records nothing", async () => {
    const fixture = memoryPorts(reactFixture);
    const writeFile = fixture.ports.fileSystem.writeFile;
    const ports = {
      ...fixture.ports,
      fileSystem: {
        ...fixture.ports.fileSystem,
        writeFile: (
          path: string,
          content: string,
          options?: { readonly mode?: number },
        ) =>
          path === "opencookie.config.ts"
            ? Promise.reject(
                new Error(`EACCES: permission denied, open '${path}'`),
              )
            : writeFile(path, content, options),
      },
    };

    const failed = initializeProject(ports, { projectRoot: "/app", yes: true });

    await expect(failed).rejects.toThrow(/src\/opencookie\.tsx/u);
    await expect(failed).rejects.toThrow(/EACCES/u);
    expect(fixture.files.has(".opencookie-init.json")).toBe(false);
  });

  it("still refuses a file of the same name that init did not create", async () => {
    const fixture = memoryPorts({
      ...reactFixture,
      "opencookie.policy.ts": "export const mine = true;\n",
    });

    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(/opencookie.policy.ts/u);
  });

  it("keeps self-hosted plain bytes idempotent and refuses bundle drift", async () => {
    const fixture = memoryPorts({
      "index.html": "<!doctype html><html><body></body></html>\n",
    });
    let asset = {
      content: "globalThis.__openCookieBundle = 1;\n",
      integrity: sha384Integrity("globalThis.__openCookieBundle = 1;\n"),
    };
    const ports: CliPorts = {
      ...fixture.ports,
      loadVanillaBrowserAsset: () =>
        Promise.resolve({
          ...asset,
          loadStylesheet: () => Promise.resolve("panel"),
        }),
    };

    await expect(
      initializeProject(ports, {
        projectRoot: "/site",
        selfHost: true,
        yes: true,
      }),
    ).resolves.toEqual({ framework: "plain-html", status: "initialized" });
    const afterFirstRun = new Map(fixture.files);
    await expect(
      initializeProject(ports, {
        projectRoot: "/site",
        selfHost: true,
        yes: true,
      }),
    ).resolves.toEqual({ framework: "plain-html", status: "unchanged" });

    asset = {
      content: "globalThis.__openCookieBundle = 2;\n",
      integrity: sha384Integrity("globalThis.__openCookieBundle = 2;\n"),
    };
    await expect(
      initializeProject(ports, {
        projectRoot: "/site",
        selfHost: true,
        yes: true,
      }),
    ).resolves.toMatchObject({ status: "unchanged" });
    expect(fixture.files).toEqual(afterFirstRun);
    fixture.files.set("vendor/opencookie/auto.iife.js", "damaged");
    const damaged = new Map(fixture.files);
    await expect(
      initializeProject(ports, {
        projectRoot: "/site",
        selfHost: true,
        yes: true,
      }),
    ).rejects.toThrow(CliConflictError);
    expect(fixture.files).toEqual(damaged);
  });

  it("refuses any conflicting generated file before installing or writing", async () => {
    const fixture = memoryPorts({
      ...reactFixture,
      "opencookie.config.ts": "// user-owned configuration\n",
    });
    const before = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);
    expect(fixture.commands).toHaveLength(0);
    expect(fixture.files).toEqual(before);
  });

  it("does not write generated files when dependency installation fails", async () => {
    const fixture = memoryPorts(reactFixture);
    fixture.ports.command.run = vi.fn(() =>
      Promise.reject(new Error("install failed")),
    );
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow("install failed");
    expect(fixture.files.has("opencookie.config.ts")).toBe(false);
  });

  // Every generated file is already on disk, and only the entrypoint edit is
  // left. An install failure must not invent an empty "it then creates" list.
  it("says to finish when an install fails and only an entrypoint edit remains", async () => {
    const fixture = memoryPorts({
      ...reactFixture,
      "package.json": JSON.stringify({
        packageManager: "npm@11",
        dependencies: { vite: "8", react: "19" },
      }),
    });
    fixture.files.delete("pnpm-lock.yaml");
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    fixture.files.set("src/main.tsx", reactEntrypoint);
    fixture.ports.command.run = () =>
      Promise.reject(new Error("npm exited with code 1."));

    const error = await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : "";
    expect(message).toBe(
      "npm exited with code 1. Init wrote nothing itself; npm may have changed package.json and its lockfile. Fix the install as shown above and run init again.",
    );
    expect(fixture.files.get("src/main.tsx")).toBe(reactEntrypoint);
  });

  it("holds one project-wide lock before running a package manager", async () => {
    const fixture = memoryPorts(reactFixture);
    let locked = false;
    const fileSystem = fixture.ports.fileSystem;
    Object.defineProperty(fileSystem, "withLock", {
      value: async <Result>(
        _path: string,
        operation: () => Promise<Result>,
      ): Promise<Result> => {
        if (locked) {
          throw new Error("OpenCookie initialization is already running.");
        }
        locked = true;
        try {
          return await operation();
        } finally {
          locked = false;
        }
      },
    });

    let releaseFirst = (): void => undefined;
    const firstCommand = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let signalStarted = (): void => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let calls = 0;
    const runCommand = vi.fn(() => {
      calls += 1;
      if (calls === 1) {
        signalStarted();
        return firstCommand;
      }
      return Promise.resolve();
    });
    fixture.ports.command.run = runCommand;

    const first = initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });
    await firstStarted;
    try {
      await expect(
        initializeProject(fixture.ports, {
          projectRoot: "/app",
          yes: true,
        }),
      ).rejects.toThrow(/already running/i);
      expect(runCommand).toHaveBeenCalledTimes(1);
    } finally {
      releaseFirst();
      await first;
    }
  });
});

describe("the installed policy is the one enforced", () => {
  // opencookie policy install rewrites opencookie.policy.ts from the published
  // policy. If the generated config hard-codes a version and a catalogue
  // revision of its own, the runtime keeps enforcing the starter policy and the
  // two drift apart silently.
  it("takes the policy version and catalogue revision from the policy module", async () => {
    const fixture = memoryPorts({
      "package.json": packageJson({ react: "latest", vite: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.tsx": reactEntrypoint,
    });

    const plan = await planInitialization(fixture.ports.fileSystem, "/app");
    const config = plan.files.find(
      ({ path }) => path === "opencookie.config.ts",
    );
    const policy = plan.files.find(
      ({ path }) => path === "opencookie.policy.ts",
    );

    expect(policy?.content).toContain("export const policyVersion");
    expect(policy?.content).toContain("export const catalogueRevision");
    expect(config?.content).toContain("catalogueRevision,");
    expect(config?.content).toContain("policyVersion,");
    expect(config?.content).not.toContain('"policy-1"');
    expect(config?.content).not.toContain('"catalogue-1"');
  });
});

describe("init recovery instructions", () => {
  const options = { projectRoot: "/app", yes: true };

  it.each([
    ["public/index.html", resolve("/My Site!draft/public")],
    ["site/index.html", ""],
  ])("points an unsupported site to the HTML in %s", async (page, folder) => {
    const site = memoryPorts({
      "package.json": packageJson({ "react-scripts": "5" }),
      [page]: "<html><body></body></html>",
    });
    await expect(
      initializeProject(site.ports, {
        ...options,
        projectRoot: resolve("/My Site!draft"),
      }),
    ).rejects.toThrow(
      `No supported framework was found in ${resolve("/My Site!draft")}. If your site has an HTML page, change to the folder that holds it${folder ? ", for example " + folder : ""} and run: npx opencookie init --self-host`,
    );
    expect(site.commands).toHaveLength(0);
  });

  it.each([
    ["app", "pages", "_app.tsx", "../app"],
    ["src/app", "src/pages", "_app.jsx", "../app"],
    ["app", "pages", "_app.js", "../app"],
  ])(
    "names both %s/ and %s/ and the relative provider import",
    async (app, pages, entry, provider) => {
      const files: Record<string, string> = {
        "package.json": packageJson({ next: "latest" }),
        "tsconfig.json": "{}",
        [`${app}/page.tsx`]: "",
        [pages]: "",
        [`${pages}/legacy.tsx`]: "",
      };
      if (entry !== "_app.tsx") files[`${pages}/${entry}`] = "";
      files[`${app}/layout.tsx`] =
        "export default function Layout({children}) {return <html><body>{children}</body></html>}";
      const project = memoryPorts(files);
      const writeLine = vi.fn<(line: string) => void>();
      const retry = () =>
        initializeProject({ ...project.ports, writeLine }, options);
      await retry();
      const message = writeLine.mock.calls.at(-1)?.[0] ?? "";
      expect(message).toContain(`Pages in ${pages}/ show no window yet`);
      expect(message).not.toContain("Move ");
      expect(message).toContain(`${pages}/${entry}`);
      expect(message).toContain(
        `import { OpenCookieRoot } from "${provider}/opencookie-provider"`,
      );
      expect(message).toContain("optional content there stays blocked");
      expect(project.files.get(`${pages}/legacy.tsx`)).toBe("");
      expect(project.files.get(`${app}/layout.tsx`)).toContain(
        "<OpenCookieRoot>",
      );
      await retry();
      expect(writeLine).toHaveBeenLastCalledWith(message);
    },
  );

  it.each([
    [
      "an alias",
      'import { OpenCookieRoot } from "@/app/opencookie-provider";',
      "<OpenCookieRoot><C /></OpenCookieRoot>",
      false,
    ],
    [
      "an unused import",
      'import { OpenCookieRoot } from "../app/opencookie-provider";',
      "<C />",
      true,
    ],
    [
      "another component",
      'import { OpenCookieRoot } from "./mine";',
      "<OpenCookieRoot><C /></OpenCookieRoot>",
      true,
    ],
    ["a syntax error", "import {", "<C />", true],
  ])(
    "asks for the pages wrapper only while it is missing: %s",
    async (_, line, page, asks) => {
      const project = memoryPorts({
        "package.json": packageJson({ next: "latest" }),
        "app/layout.jsx":
          "export default function Layout({children}) { return <html><body>{children}</body></html> }",
        app: "",
        pages: "",
        "pages/_app.jsx": `${line}\nexport default function App({ Component: C }) { return ${page}; }`,
      });
      const plan = await planInitialization(project.ports.fileSystem, "/app");
      expect(
        plan.nextSteps.some((step) => step.startsWith("Pages in pages/")),
      ).toBe(asks);
    },
  );

  it("supplies the pages wrapper without types to a JavaScript project", async () => {
    const project = memoryPorts({
      "package.json": packageJson({ next: "latest" }),
      "app/layout.jsx":
        "export default function Layout({children}) { return <html><body>{children}</body></html> }",
      app: "",
      pages: "",
    });
    const plan = await planInitialization(project.ports.fileSystem, "/app");
    const step = plan.nextSteps.at(-1) ?? "";
    expect(step).toContain("create pages/_app.jsx with this code:");
    expect(step).not.toContain("AppProps");
  });

  it("initializes the App Router alongside pages and supplies the Pages Router wrapper", async () => {
    const project = memoryPorts({
      "package.json": packageJson({ next: "latest" }),
      "tsconfig.json": "{}",
      "app/layout.tsx":
        "export default function Layout({children}) { return <html><body>{children}</body></html> }",
      app: "",
      pages: "",
      "pages/legacy.tsx": "export default function Page(){return null}",
    });
    const writeLine = vi.fn<(line: string) => void>();
    await initializeProject({ ...project.ports, writeLine }, options);
    const message = writeLine.mock.calls.at(-1)?.[0] ?? "";
    expect(message).toContain("create pages/_app.tsx");
    const app = message.slice(
      message.indexOf("import { OpenCookieRoot }"),
      message.lastIndexOf("}") + 1,
    );
    expect(app).toContain(
      "<OpenCookieRoot><Component {...pageProps} /></OpenCookieRoot>",
    );
    project.files.set("pages/_app.tsx", app);
    expect(project.files.get("pages/_app.tsx")).toContain(
      'from "../app/opencookie-provider"',
    );
    writeLine.mockClear();
    await initializeProject({ ...project.ports, writeLine }, options);
    expect(writeLine.mock.calls).toEqual([
      ["OpenCookie is already initialized. No files changed."],
    ]);
    expect(project.files.get("app/layout.tsx")).toContain("<OpenCookieRoot>");
    expect(project.files.get("app/opencookie-provider.tsx")).toContain(
      "export function OpenCookieRoot",
    );
  });

  it.each([
    { "@react-router/dev": "7", vite: "7", react: "19" },
    { "@react-router/dev": "7" },
    { vite: "7", react: "19" },
  ])("gives React Router a script setup for %j", async (dependencies) => {
    const site = memoryPorts({
      "package.json": JSON.stringify({ dependencies }),
      "app/root.tsx": "export default function Root(){return <Outlet/>}",
    });
    await expect(initializeProject(site.ports, options)).rejects.toThrow(
      "Init can't set up React Router framework mode yet.",
    );
    await expect(initializeProject(site.ports, options)).rejects.toThrow(
      "init --self-host --cwd public.",
    );
    expect(site.commands).toHaveLength(0);
  });

  it("moves the self-hosted template into the React Router layout with the scripts", async () => {
    const router = memoryPorts({
      "package.json": packageJson({ "@react-router/dev": "7" }),
    });
    await expect(initializeProject(router.ports, options)).rejects.toThrow(
      /stylesheet link.*Layout.*app\/root\.tsx/u,
    );
    const site = memoryPorts({ "index.html": "<html><body></body></html>" });
    await initializeProject(
      {
        ...site.ports,
        loadVanillaBrowserAsset: () =>
          Promise.resolve({
            content: "browser",
            loadStylesheet: () => Promise.resolve("panel"),
            integrity: sha384Integrity("browser"),
          }),
      },
      { ...options, projectRoot: "/app/public", selfHost: true },
    );
    const snippet = site.files.get(".opencookie/snippet.html");
    expect(snippet).toContain('href="/vendor/opencookie/panel.css"');
    expect(site.files.get("index.html")).toContain(snippet?.trim());
    expect(site.files.has("vendor/opencookie/panel.css")).toBe(true);
    expect(site.ports.writeLine).toHaveBeenCalledWith(
      expect.stringContaining("stylesheet link"),
    );
  });

  it("shares the chosen stylesheet across both Next routers and keeps the Pages step last on retry", async () => {
    const site = memoryPorts({
      "package.json": packageJson({ next: "latest" }),
      app: "",
      pages: "",
      "app/layout.tsx":
        "export default function Layout({children}) { return <html><body>{children}</body></html> }",
      "pages/demo.tsx": "export default function Demo(){return null}",
    });
    const writeLine = vi.fn<(line: string) => void>();
    const run = (template: "panel" | "minimal") =>
      initializeProject({ ...site.ports, writeLine }, { ...options, template });
    await run("panel");
    const step = writeLine.mock.calls.at(-1)?.[0];
    expect(step).toContain('from "../app/opencookie-provider"');
    expect(site.files.get("app/opencookie-provider.tsx")).toContain(
      "/templates/panel.css",
    );
    const before = new Map(site.files);
    await expect(run("minimal")).resolves.toMatchObject({
      status: "unchanged",
    });
    expect(site.files).toEqual(before);
    expect(writeLine).toHaveBeenLastCalledWith(step);
    expect(writeLine).toHaveBeenCalledWith(
      expect.stringContaining(
        "Template: panel. To switch, see https://docs.opencookie.dev/recipes/a11y-i18n-theming/#choose-a-window",
      ),
    );
  });

  it("protects the existing public page before suggesting a temporary one", async () => {
    const site = memoryPorts({
      "package.json": packageJson({ "@react-router/dev": "8" }),
      "public/index.html": "original",
    });
    await expect(
      initializeProject(site.ports, {
        ...options,
        projectRoot: resolve("/My Site!draft"),
      }),
    ).rejects.toThrow(
      `In ${resolve("/My Site!draft")}: move public/index.html aside first`,
    );
    await expect(
      initializeProject(site.ports, {
        ...options,
        projectRoot: resolve("/My Site!draft"),
      }),
    ).rejects.toThrow(
      "build before you restore the original public/index.html. Copy build/ and package.json to a clean folder, install dependencies there and run npm start there so the saved page cannot hide the home route.",
    );
    expect(site.files.get("public/index.html")).toBe("original");
  });

  it("wires a public HTML page and supplies the script elements for the router layout", async () => {
    const site = memoryPorts({ "index.html": "<html><body></body></html>" });
    const content = "window.loaded = true;";
    await initializeProject(
      {
        ...site.ports,
        loadVanillaBrowserAsset: () =>
          Promise.resolve({
            content,
            integrity: sha384Integrity(content),
            loadStylesheet: () => Promise.resolve("panel"),
          }),
      },
      { ...options, projectRoot: "/app/public", selfHost: true },
    );
    expect(site.files.get("vendor/opencookie/auto.iife.js")).toBe(content);
    const snippet = site.files.get(".opencookie/snippet.html");
    expect(snippet).toContain('src="/vendor/opencookie/auto.iife.js"');
    expect(snippet).toContain('data-src="/opencookie-demo.js"');
    expect(site.files.get("index.html")).toContain(snippet?.trim());
    if (!snippet) throw new Error("Missing script snippet");
    const layout = `<body>${snippet.replace("crossorigin", "crossOrigin")}<Scripts /></body>`;
    expect(layout).toContain('crossOrigin="anonymous"');
    expect(layout).toContain("</script>\n<Scripts />");
  });

  it.each([
    ["pnpm", "pnpm-lock.yaml", "Ignored build scripts: esbuild", true],
    ["npm", "package-lock.json", "npm exited with code 1.", false],
    ["bun", "bun.lock", "bun exited with code 1.", false],
  ] as const)(
    "warns of possible changes by %s and completes on retry",
    async (manager, lock, detail, pnpm) => {
      const project = memoryPorts({
        "package.json": packageJson({ react: "19", vite: "7" }),
        [lock]: "before",
        "src/main.tsx": reactEntrypoint,
      });
      const run = vi
        .fn(() => Promise.resolve())
        .mockImplementationOnce(() => {
          project.files.set(
            "package.json",
            packageJson({ react: "19", vite: "7", extra: "1" }),
          );
          project.files.set(lock, "after");
          return Promise.reject(new Error(detail));
        });
      const retry = () =>
        initializeProject(
          { ...project.ports, command: { run } },
          { ...options, projectRoot: "/work space/app" },
        );
      await expect(retry()).rejects.toThrow(
        `Init wrote nothing itself; ${manager} may have changed package.json and its lockfile. Fix the install as shown above and run init again; it then creates`,
      );
      if (pnpm)
        await expect(
          initializeProject(
            {
              ...project.ports,
              command: { run: () => Promise.reject(new Error("other error")) },
            },
            { ...options, projectRoot: "/work space/app" },
          ),
        ).rejects.toThrow(
          `If pnpm lists ignored build scripts, run pnpm approve-builds in ${resolve("/work space/app")} first.`,
        );
      expect(project.files.get(lock)).toBe("after");
      expect(project.files.get("src/main.tsx")).toBe(reactEntrypoint);
      await expect(retry()).resolves.toMatchObject({ status: "initialized" });
      expect(project.files.get("src/main.tsx")).toContain("<OpenCookieRoot>");
    },
  );
});

it("does not claim to know which files changed and preserves the original error", async () => {
  const project = memoryPorts({
    "package.json": packageJson({ react: "19", vite: "8" }),
    "src/main.tsx": reactEntrypoint,
  });
  const failure = new Error("npm exited with code 1.");
  project.ports.command.run = () => {
    project.files.set("package-lock.json", "{}");
    return Promise.reject(failure);
  };
  const result = await initializeProject(project.ports, {
    projectRoot: "/app",
    yes: true,
  }).catch((error: unknown) => error);
  if (!(result instanceof Error)) throw new Error("Expected npm to fail");
  expect(result.cause).toBe(failure);
  expect(result.message).toContain(
    "Init wrote nothing itself; npm may have changed package.json and its lockfile.",
  );
});

it("points a framework project to init without --self-host", async () => {
  const project = memoryPorts({
    "package.json": packageJson({ vite: "8", react: "19" }),
    "src/main.tsx": reactEntrypoint,
  });
  await expect(
    initializeProject(project.ports, {
      projectRoot: "/app",
      yes: true,
      selfHost: true,
    }),
  ).rejects.toThrow("Run init again without --self-host.");
});

it("keeps a Vite app with a module script and app/root.tsx on its normal path", async () => {
  const project = memoryPorts({
    "package.json": packageJson({ vite: "8", react: "19" }),
    "index.html": '<script type="module" src="/src/main.tsx"></script>',
    "app/root.tsx": "",
    "src/main.tsx": reactEntrypoint,
  });
  await expect(
    initializeProject(project.ports, { projectRoot: "/app", yes: true }),
  ).resolves.toMatchObject({ framework: "react-vite" });
});

it.each([
  ["nuxt", "nuxt.config.ts", "export default defineNuxtConfig({})"],
  [
    "astro",
    "astro.config.mjs",
    'import { defineConfig } from "astro/config"; export default defineConfig({})',
  ],
])(
  "can retry after creating the suggested %s config",
  async (framework, path, source) => {
    const project = memoryPorts({
      "package.json": packageJson({ [framework]: "^4.0.0" }),
    });
    const options = { projectRoot: "/app", yes: true };
    await expect(initializeProject(project.ports, options)).rejects.toThrow(
      source,
    );
    project.files.set(path, source);
    await expect(
      initializeProject(project.ports, options),
    ).resolves.toMatchObject({ status: "initialized" });
    expect(project.files.get(path)).toContain("opencookie:init");
  },
);

it.each([
  ["app", "src/pages"],
  ["pages", "src/app"],
])("refuses split Next.js folders %s and %s", async (dir, ignored) => {
  const project = memoryPorts({
    "package.json": packageJson({ next: "latest" }),
    [dir]: "",
    [ignored]: "",
    "app/layout.tsx":
      "export default function Layout({children}){return <html><body>{children}</body></html>}",
    [ignored + "/index.tsx"]: "unchanged",
  });
  if (dir === "pages") project.files.delete("app/layout.tsx");
  const before = new Map(project.files);
  await expect(
    initializeProject(project.ports, { projectRoot: "/app", yes: true }),
  ).rejects.toThrow("Move both under the same folder");
  expect(project.commands).toHaveLength(0);
  expect(project.files).toEqual(before);
  expect(project.files.get(ignored + "/index.tsx")).toBe("unchanged");
});

it("leaves lockfiles unread during a failed workspace add", async () => {
  const site = memoryPorts({
    "package.json": packageJson({ vite: "8", react: "19" }),
    "pnpm-lock.yaml": "not readable",
    "src/main.tsx": reactEntrypoint,
  });
  const read = vi.fn((path: string) => site.ports.fileSystem.readFile(path));
  const run = () => Promise.reject(new Error("pnpm exited with code 1."));
  const attempt = initializeProject(
    {
      ...site.ports,
      command: { run },
      fileSystem: { ...site.ports.fileSystem, readFile: read },
    },
    { projectRoot: resolve("/workspace/pkg"), yes: true },
  );
  await expect(attempt).rejects.toThrow(
    `If pnpm lists ignored build scripts, run pnpm approve-builds in ${resolve("/workspace/pkg")} first.`,
  );
  expect(read).not.toHaveBeenCalledWith("pnpm-lock.yaml");
});

describe("the init template", () => {
  const site = { "index.html": "<html><body></body></html>" };
  const asset = { content: "script", integrity: sha384Integrity("script") };

  const loadStylesheet = () => Promise.resolve("/* fixture */");
  const hint = (look: string) =>
    `Template: ${look}. To switch, see https://docs.opencookie.dev/recipes/a11y-i18n-theming/#choose-a-window`;

  it("refuses a JavaScript-only port when the template needs local CSS", async () => {
    const { ports } = memoryPorts(site);
    const local = {
      selfHost: true,
      loadVanillaBrowserAsset: () => Promise.resolve(asset),
    };
    await expect(
      planInitialization(ports.fileSystem, "/site", {
        ...local,
        template: "panel",
      }),
    ).rejects.toThrow(/loadStylesheet/u);
    await expect(
      planInitialization(ports.fileSystem, "/site", {
        ...local,
        template: "default",
      }),
    ).resolves.toMatchObject({ framework: "plain-html" });
  });

  it.each(["local", "cdn", "vite", "astro"])(
    "keeps the %s record across manual switches",
    async (kind) => {
      const { files, ports } = memoryPorts(
        kind === "astro"
          ? {
              "package.json": packageJson({ astro: "latest" }),
              "astro.config.mjs":
                'import {defineConfig} from "astro/config"; export default defineConfig({})',
            }
          : kind === "vite"
            ? {
                "package.json": packageJson({
                  vite: "latest",
                  react: "latest",
                }),
                "src/main.tsx": reactEntrypoint,
              }
            : site,
      );
      const local = kind === "local";
      const options = { projectRoot: "/site", yes: true, selfHost: local };
      const chooseTemplate = vi.fn(() => Promise.resolve("minimal" as const));
      const loader = vi.fn(() => Promise.resolve("panel"));
      const helpers = {
        ...ports,
        chooseTemplate,
        loadVanillaBrowserAsset: () =>
          Promise.resolve({ ...asset, loadStylesheet: loader }),
      };
      await initializeProject(helpers, options);
      const html = local || kind === "cdn";
      const paths = html
        ? ["index.html", ".opencookie/snippet.html"]
        : [
            kind === "astro"
              ? "src/opencookie.styles.ts"
              : "src/opencookie.tsx",
          ];
      const panel = paths.map((path) => files.get(path) ?? "");
      for (const to of ["soft", "default", "panel"]) {
        for (const [index, path] of paths.entries()) {
          const original = panel[index] ?? "";
          expect(original).toContain("panel.css");
          files.set(
            path,
            to === "default"
              ? original.replace(/^.*panel\.css.*\n?/mu, "")
              : original
                  .replace("panel.css", to + ".css")
                  .replace(sha384Integrity("panel"), sha384Integrity(to)),
          );
        }
        if (local) {
          files.delete("vendor/opencookie/panel.css");
          if (to !== "default")
            files.set("vendor/opencookie/" + to + ".css", to);
        }
        const before = new Map(files);
        loader.mockClear();
        vi.mocked(ports.writeLine).mockClear();
        await expect(
          initializeProject(helpers, {
            ...options,
            yes: false,
            template: "minimal",
          }),
        ).resolves.toMatchObject({ status: "unchanged" });
        expect(ports.writeLine).toHaveBeenCalledTimes(1);
        expect(ports.writeLine).toHaveBeenLastCalledWith(hint(to));
        expect(files).toEqual(before);
        expect(loader).not.toHaveBeenCalled();
        expect(chooseTemplate).not.toHaveBeenCalled();
      }
    },
  );

  it("reads only executable imports in a retained provider", async () => {
    const { ports, files } = memoryPorts({
      "package.json": packageJson({ vite: "latest", react: "latest" }),
      "src/main.tsx": reactEntrypoint,
    });
    const options = { projectRoot: "/site", yes: true };
    await initializeProject(ports, options);
    const path = "src/opencookie.tsx";
    files.set(
      path,
      '// import "@opencookie-dev/vanilla/templates/soft.css";\n' +
        (files.get(path) ?? ""),
    );
    await initializeProject(ports, { ...options, template: "minimal" });
    expect(ports.writeLine).toHaveBeenLastCalledWith(hint("panel"));
  });

  it.each(["astro", "cdn", "local", "vite"])(
    "finishes an interrupted %s install at each write",
    async (kind) => {
      const html = kind === "local" || kind === "cdn";
      const initial =
        kind === "astro"
          ? {
              "package.json": packageJson({ astro: "latest" }),
              "astro.config.mjs":
                'import {defineConfig} from "astro/config"; export default defineConfig({})',
            }
          : html
            ? site
            : {
                "package.json": packageJson({
                  react: "latest",
                  vite: "latest",
                }),
                "src/main.tsx": reactEntrypoint,
              };
      const options = {
        projectRoot: "/app",
        yes: true,
        selfHost: kind === "local",
      };
      const loadVanillaBrowserAsset = () =>
        Promise.resolve({ ...asset, loadStylesheet });
      const original = memoryPorts(initial);
      const plan = await planInitialization(original.ports.fileSystem, "/app", {
        ...options,
        loadVanillaBrowserAsset,
      });
      const writes = [
        ...plan.files.slice(1),
        ...plan.edits,
        ...plan.files.slice(0, 1),
      ];
      for (let i = 1; i <= writes.length; i++) {
        const retry = memoryPorts(initial);
        for (const file of writes.slice(0, i))
          retry.files.set(file.path, file.content);
        const helpers = { ...retry.ports, loadVanillaBrowserAsset };
        await initializeProject(helpers, { ...options, selfHost: false });
        for (const file of writes)
          expect(retry.files.get(file.path)).toBe(file.content);
        await expect(
          initializeProject(helpers, options),
        ).resolves.toMatchObject({ status: "unchanged" });
      }
    },
  );

  it("resumes a pre-template Astro client after shared files were written", async () => {
    const { ports, files } = memoryPorts({
      "package.json": packageJson({ astro: "latest" }),
      "astro.config.mjs":
        'import {defineConfig} from "astro/config"; export default defineConfig({})',
    });
    const options = { projectRoot: "/site", yes: true };
    const plan = await planInitialization(ports.fileSystem, "/site");
    const original =
      plan.files.find((f) => f.path === "src/opencookie.start.ts")?.content ??
      "";
    files.set("src/opencookie.client.ts", original);
    await initializeProject(ports, { ...options, template: "soft" });
    expect(ports.writeLine).toHaveBeenCalledWith(
      expect.stringContaining(
        "https://docs.opencookie.dev/recipes/a11y-i18n-theming/#choose-a-window",
      ),
    );
    expect(ports.writeLine).not.toHaveBeenCalledWith(
      expect.stringContaining("add import"),
    );
    expect(files.get("src/opencookie.client.ts")).toEqual(original);
    expect(files.has(".opencookie-init.json")).toBe(true);
    expect(files.get("astro.config.mjs")).not.toContain("opencookie.styles.js");
  });

  it("resumes a legacy Svelte layout without reading a commented import", async () => {
    const { ports, files } = memoryPorts({
      "package.json": packageJson({ "@sveltejs/kit": "latest" }),
      "svelte.config.js": "export default {}",
      "src/routes/+layout.svelte":
        '<script lang="ts">let { children } = $props();</script>\n{@render children()}',
    });
    const options = { projectRoot: "/site", yes: true };
    await initializeProject(ports, options);
    const path = "src/routes/+layout.svelte";
    files.set(
      path,
      (files.get(path) ?? "").replace(
        "</script>",
        '/*\n  import OpenCookieProvider from "$lib/OpenCookieProvider.svelte";\n*/\n</script>',
      ),
    );
    await expect(initializeProject(ports, options)).resolves.toMatchObject({
      status: "unchanged",
    });
  });

  it("restores the linked file from the active block even when the snippet selects another look", async () => {
    const { helpers, files, options } = await localPage();
    const path = "vendor/opencookie/soft.css";
    files.set(
      "index.html",
      (files.get("index.html") ?? "").replace("/panel.css", "/soft.css"),
    );
    files.delete("vendor/opencookie/panel.css");
    await initializeProject(helpers, options);
    expect(files.get(path)).toBe("/* fixture */");
    expect(files.has("vendor/opencookie/panel.css")).toBe(false);
  });

  it("registers the Astro page hook despite inactive examples", async () => {
    const call = 'openCookie({ entrypoint: "/src/opencookie.client.ts" })';
    const project = memoryPorts({
      "package.json": packageJson({ astro: "latest" }),
      "astro.config.mjs":
        'import {defineConfig} from "astro/config"; export default defineConfig({integrations:[// ' +
        call +
        "\nexample(`" +
        call +
        "`)]})",
    });
    await initializeProject(project.ports, { projectRoot: "/site", yes: true });
    expect(project.files.get("astro.config.mjs")).toContain("page-ssr");
  });

  it("names the Astro page import retained before the marker", async () => {
    const { ports, files } = memoryPorts({
      "package.json": packageJson({ astro: "latest" }),
      "astro.config.mjs":
        'import {defineConfig} from "astro/config"; export default defineConfig({})',
    });
    const options = { projectRoot: "/site", yes: true };
    await initializeProject(ports, { ...options, template: "default" });
    files.delete(".opencookie-init.json");
    await initializeProject(ports, { ...options, template: "soft" });
    expect(ports.writeLine).toHaveBeenCalledWith(
      'To use soft, add import "@opencookie-dev/vanilla/templates/soft.css"; in src/opencookie.styles.ts.',
    );
  });

  async function localPage() {
    const { ports, files } = memoryPorts(site);
    const helpers = {
      ...ports,
      loadVanillaBrowserAsset: () =>
        Promise.resolve({ ...asset, loadStylesheet }),
    };
    const options = { projectRoot: "/site", yes: true, selfHost: true };
    await initializeProject(helpers, options);
    return { helpers, files, options };
  }

  it.each(["start", "styles"])(
    "stops before shadowing Astro's %s module",
    async (name) => {
      const path = "src/opencookie." + name + ".js";
      const { ports, files } = memoryPorts({
        "package.json": packageJson({ astro: "latest" }),
        "astro.config.mjs":
          'import { defineConfig } from "astro/config"; export default defineConfig({})',
        [path]: "existing",
      });
      const before = new Map(files);
      await expect(
        initializeProject(ports, { projectRoot: "/site", yes: true }),
      ).rejects.toThrow(path);
      expect(files).toEqual(before);
    },
  );

  it.each(["loader", "stylesheet", "missing stylesheet"])(
    "accepts an indented matching pin among several for the %s",
    async (kind) => {
      const { helpers, files, options } = await localPage();
      const path =
        kind === "loader"
          ? "vendor/opencookie/auto.iife.js"
          : "vendor/opencookie/panel.css";
      const pin = sha384Integrity(files.get(path) ?? "");
      const formatted = "\n  " + sha384Integrity("other") + "\t" + pin + "\n  ";
      const html = (files.get("index.html") ?? "").replace(pin, formatted);
      files.set("index.html", html);
      if (kind === "missing stylesheet") files.delete(path);
      await initializeProject(helpers, options);
      expect(sha384Integrity(files.get(path) ?? "")).toBe(pin);
      expect(files.get("index.html")).toBe(html);
    },
  );

  it("follows the strongest pin, as the browser does", async () => {
    const { helpers, files, options } = await localPage();
    const pin = sha384Integrity(files.get("vendor/opencookie/panel.css") ?? "");
    const stronger =
      "sha512-" + createHash("sha512").update("other").digest("base64");
    const html = files.get("index.html") ?? "";
    files.set("index.html", html.replace(pin, pin + " " + stronger));
    await expect(initializeProject(helpers, options)).rejects.toThrow(
      "panel.css",
    );
  });

  it("requires a complete integrity token", async () => {
    const { helpers, files, options } = await localPage();
    const pin = sha384Integrity(files.get("vendor/opencookie/panel.css") ?? "");
    const html = (files.get("index.html") ?? "").replace(
      pin,
      pin + "extra " + sha384Integrity("other"),
    );
    files.set("index.html", html);
    await expect(initializeProject(helpers, options)).rejects.toThrow(
      "panel.css",
    );
  });

  it("checks the bytes of a present linked stylesheet", async () => {
    const { helpers, files, options } = await localPage();
    files.set("vendor/opencookie/panel.css", "edited");
    const before = new Map(files);
    await expect(initializeProject(helpers, options)).rejects.toThrow(
      /panel\.css.*does not match.*version control.*vanilla/u,
    );
    expect(files).toEqual(before);
  });

  it.each([undefined, "default"] as const)(
    "supports the earlier self-host ports with template %s",
    async (template) => {
      const { ports, files } = memoryPorts(site);
      const { exists, mkdir, readFile, replaceFile, withLock, writeFile } =
        ports.fileSystem;
      const fileSystem = {
        exists,
        mkdir,
        readFile,
        replaceFile,
        withLock,
        writeFile,
      };
      const content = "/* café */";
      const loadVanillaBrowserAsset = () =>
        Promise.resolve({ content, integrity: sha384Integrity(content) });
      const { command, confirm, writeLine } = ports;
      const local = {
        command,
        confirm,
        writeLine,
        fileSystem,
        loadVanillaBrowserAsset,
      };
      const options = {
        projectRoot: "/site",
        yes: true,
        selfHost: true,
        ...(template ? { template } : {}),
      };
      const plan = await planInitialization(fileSystem, "/site", {
        selfHost: true,
        loadVanillaBrowserAsset,
        ...(template ? { template } : {}),
      });
      expect(plan.files.some((file) => file.path.endsWith(".css"))).toBe(false);
      await initializeProject(local, options);
      expect(files.get("index.html")).not.toContain("stylesheet");
      await expect(initializeProject(local, options)).resolves.toMatchObject({
        status: "unchanged",
      });
      files.set("vendor/opencookie/auto.iife.js", "edited");
      await expect(initializeProject(local, options)).rejects.toThrow(
        /does not match/u,
      );
    },
  );

  it("leaves a replaced demo URL alone", async () => {
    const { helpers, files, options } = await localPage();
    files.set(
      "index.html",
      (files.get("index.html") ?? "").replace("/opencookie-demo.js", "/own.js"),
    );
    files.delete("opencookie-demo.js");
    const before = new Map(files);
    await initializeProject(helpers, options);
    expect(files).toEqual(before);
  });

  it("restores a missing demo on a recorded local page", async () => {
    const { helpers, files, options } = await localPage();
    const path = "opencookie-demo.js";
    const before = new Map(files);
    files.delete(path);
    await initializeProject(helpers, options);
    expect(files).toEqual(before);
  });

  it("recovers a linked stylesheet only with the page's checksum", async () => {
    const { helpers, files, options } = await localPage();
    const css = "vendor/opencookie/panel.css";
    const expected = files.get(css);
    files.delete(css);
    const before = new Map(files);
    await expect(
      initializeProject(
        {
          ...helpers,
          loadVanillaBrowserAsset: () =>
            Promise.resolve({
              ...asset,
              loadStylesheet: () => Promise.resolve("changed"),
            }),
        },
        options,
      ),
    ).rejects.toThrow(/panel\.css.*vanilla/u);
    expect(files).toEqual(before);
    await initializeProject(helpers, { ...options, template: "soft" });
    expect(files.get(css)).toEqual(expected);
  });

  it.each(["/shop/vendor/", "https://assets.example/vendor/"])(
    "never reads or repairs root assets for %s",
    async (prefix) => {
      const { helpers, files, options } = await localPage();
      files.set(
        "index.html",
        (files.get("index.html") ?? "").replaceAll("/vendor/", prefix),
      );
      files.delete("vendor/opencookie/panel.css");
      files.delete("vendor/opencookie/auto.iife.js");
      const before = new Map(files);
      await expect(
        initializeProject(
          {
            ...helpers,
            loadVanillaBrowserAsset: () =>
              Promise.reject(Error("unexpected installed asset")),
          },
          options,
        ),
      ).resolves.toMatchObject({ status: "unchanged" });
      expect(files).toEqual(before);
    },
  );

  it("restores a cache-busted root stylesheet and recognizes a loader fragment", async () => {
    const { helpers, files, options } = await localPage();
    const css = "vendor/opencookie/panel.css",
      expected = files.get(css);
    files.delete(css);
    files.set(
      "index.html",
      (files.get("index.html") ?? "")
        .replace("panel.css", "panel.css?v=1#one")
        .replace("auto.iife.js", "auto.iife.js#old"),
    );
    await initializeProject(helpers, options);
    expect(files.get(css)).toBe(expected);
  });

  it.each([undefined, "truncated"])(
    "requires the pinned loader without offering a replacement pin (%s)",
    async (content) => {
      const { helpers, files, options } = await localPage();
      const path = "vendor/opencookie/auto.iife.js";
      if (content === undefined) files.delete(path);
      else files.set(path, content);
      const before = new Map(files);
      await expect(initializeProject(helpers, options)).rejects.toThrow(
        content === undefined
          ? /missing .*auto\.iife.*version control.*dist\/auto.*vanilla/iu
          : /auto\.iife.*does not match.*version control.*dist\/auto.*vanilla/iu,
      );
      expect(files).toEqual(before);
    },
  );

  it("follows the CDN switch instruction and retries the converted page", async () => {
    const { ports, files } = memoryPorts(site);
    const options = { projectRoot: "/site", yes: true };
    await initializeProject(ports, options);
    const local = {
      ...ports,
      loadVanillaBrowserAsset: () =>
        Promise.resolve({ ...asset, loadStylesheet }),
    };
    await expect(
      initializeProject(local, { ...options, selfHost: true }),
    ).rejects.toThrow(/delete .*snippet.*init.*--self-host/u);
    files.set(
      "index.html",
      (files.get("index.html") ?? "").replace(
        /<!-- opencookie:init:script -->[\s\S]*?<!-- \/opencookie:init:script -->/u,
        "",
      ),
    );
    files.delete(".opencookie/snippet.html");
    files.delete(".opencookie-init.json");
    await initializeProject(local, { ...options, selfHost: true });
    const after = new Map(files);
    await expect(initializeProject(local, options)).resolves.toMatchObject({
      status: "unchanged",
    });
    expect(files).toEqual(after);
    expect(files.get("index.html")).toContain(
      "/vendor/opencookie/auto.iife.js",
    );
    expect(files.get("index.html")).not.toContain("cdn.jsdelivr.net");
  });

  it("accepts a pinned older local loader without advice", async () => {
    const { helpers, files, options } = await localPage();
    files.set("vendor/opencookie/auto.iife.js", "old");
    files.set(
      "index.html",
      (files.get("index.html") ?? "").replace(
        asset.integrity,
        sha384Integrity("old"),
      ),
    );
    vi.mocked(helpers.writeLine).mockClear();
    await initializeProject(helpers, options);
    expect(helpers.writeLine).toHaveBeenCalledTimes(1);
    expect(helpers.writeLine).toHaveBeenCalledWith(
      expect.stringContaining("already initialized"),
    );
  });

  it("identifies an absent loader even on an earlier page", async () => {
    const { helpers, files, options } = await localPage();
    files.set(
      "index.html",
      (files.get("index.html") ?? "").replace(/^<script defer.*$/mu, ""),
    );
    await expect(initializeProject(helpers, options)).rejects.toThrow(
      /one loader.*snippet/u,
    );
  });

  it("starts on the CDN without inspecting an unrelated vendor tree", async () => {
    const { ports, files } = memoryPorts(site);
    const exists = ports.fileSystem.exists;
    const guarded = {
      ...ports,
      fileSystem: {
        ...ports.fileSystem,
        exists: (path: string) => {
          if (path.startsWith("vendor/")) throw Error("vendor probed");
          return exists(path);
        },
      },
    };
    await initializeProject(guarded, { projectRoot: "/site", yes: true });
    expect(files.get("index.html")).toContain("/templates/panel.css");
  });

  it("keeps a published loader pin after the CDN snippet write", async () => {
    const { ports, files } = memoryPorts(site);
    const plan = await planInitialization(ports.fileSystem, "/site", {
      template: "default",
    });
    const snippet =
      plan.files.find((f) => f.path === ".opencookie/snippet.html")?.content ??
      "";
    const version = "0.1.0";
    const checksum = PUBLISHED_LOADERS[version] ?? "";
    expect(checksum).toMatch(/^sha384-/u);
    const saved = snippet
      .replace(/vanilla@[\d.]+/u, "vanilla@" + version)
      .replace(/sha384-[A-Za-z\d+/]{64}/u, checksum);
    files.set(".opencookie/snippet.html", saved);
    await initializeProject(ports, { projectRoot: "/site", yes: true });
    expect(files.get("index.html")).toContain(saved.trim());
  });

  it("names the missing starter in a recorded HTML page", async () => {
    const { helpers, files, options } = await localPage();
    files.set(
      "index.html",
      (files.get("index.html") ?? "").replace(
        /^<script type="text\/plain".*$/mu,
        "",
      ),
    );
    await expect(initializeProject(helpers, options)).rejects.toThrow(
      /starter.*snippet/u,
    );
  });

  it("preserves an earlier local record listing the old CSS even after it was removed", async () => {
    const { ports, files } = memoryPorts(site);
    const helpers = {
      ...ports,
      loadVanillaBrowserAsset: () =>
        Promise.resolve({ ...asset, loadStylesheet }),
    };
    const options = { projectRoot: "/site", yes: true, selfHost: true };
    await initializeProject(helpers, { ...options, template: "default" });
    const marker = ".opencookie-init.json";
    const original = files.get(marker) ?? "";
    files.set(
      marker,
      original.replace(
        '"vendor/opencookie/auto.iife.js"',
        '"vendor/opencookie/auto.iife.js",\n    "vendor/opencookie/panel.css"',
      ),
    );
    const before = new Map(files);
    expect(files.get(marker)).toContain("panel.css");
    await expect(initializeProject(helpers, options)).resolves.toMatchObject({
      status: "unchanged",
    });
    expect(files).toEqual(before);
  });

  it("loads Astro CSS in the frontmatter of every page", async () => {
    const { ports, files } = memoryPorts({
      "package.json": packageJson({ astro: "latest" }),
      "astro.config.mjs":
        'import {defineConfig} from "astro/config"; export default defineConfig({})',
    });
    await initializeProject(ports, { projectRoot: "/app", yes: true });
    expect(files.get("astro.config.mjs")).toContain("page-ssr");
    expect(files.get("src/opencookie.styles.ts")).toContain(
      "templates/panel.css",
    );
    expect(files.get("src/opencookie.start.ts")).not.toContain("templates/");
  });

  // The unstyled output has the 0.4.9 record, snippet and managed block.
  it.each(["default", "panel"] as const)(
    "refuses --self-host on an existing CDN site (%s)",
    async (template) => {
      const { ports, files } = memoryPorts(site);
      const options = { projectRoot: "/site", yes: true };
      await initializeProject(ports, { ...options, template });
      const before = new Map(files);
      await expect(
        initializeProject(
          { ...ports, loadVanillaBrowserAsset: () => Promise.resolve(asset) },
          { ...options, selfHost: true },
        ),
      ).rejects.toThrow(/index\.html/u);
      expect(ports.writeLine).not.toHaveBeenCalledWith(
        expect.stringContaining("already initialized"),
      );
      await expect(
        initializeProject(ports, { ...options, selfHost: true }),
      ).rejects.toThrow(
        /remove.*markers.*snippet.*init.*--self-host.*changes/iu,
      );
      expect(files).toEqual(before);
    },
  );

  it.each(["default", "panel"] as const)(
    "leaves self-hosted %s alone without flags",
    async (template) => {
      const { ports, files } = memoryPorts(site);
      const chooseTemplate = vi.fn(() => Promise.resolve("minimal" as const));
      const local = {
        ...ports,
        chooseTemplate,
        loadVanillaBrowserAsset: () =>
          Promise.resolve({ ...asset, loadStylesheet }),
      };
      await initializeProject(local, {
        projectRoot: "/site",
        yes: true,
        template,
        selfHost: true,
      });
      const before = new Map(files);
      await expect(
        initializeProject(local, { projectRoot: "/site", yes: false }),
      ).resolves.toMatchObject({ status: "unchanged" });
      expect(chooseTemplate).not.toHaveBeenCalled();
      expect(files).toEqual(before);
    },
  );

  it.each(["panel", "soft", "minimal"] as const)(
    "pins %s to the script release and copies its exact self-hosted bytes",
    async (template) => {
      const css = readFileSync(
        new URL(
          "../../adapters/vanilla/templates/" + template + ".css",
          import.meta.url,
        ),
        "utf8",
      );
      for (const selfHost of [true, false]) {
        const { ports } = memoryPorts(site);
        const plan = await planInitialization(ports.fileSystem, "/site", {
          selfHost,
          template,
          loadVanillaBrowserAsset: () =>
            Promise.resolve({
              ...asset,
              loadStylesheet: () => Promise.resolve(css),
            }),
        });
        const snippet =
          plan.files.find((file) => file.path === ".opencookie/snippet.html")
            ?.content ?? "";
        const base =
          /src="([^"]+)\/dist\/auto.iife.js"/u.exec(snippet)?.[1] ?? "";
        const local = "vendor/opencookie/" + template + ".css";
        const href = selfHost
          ? "/" + local
          : base + "/templates/" + template + ".css";
        expect(snippet).toContain(
          '<link rel="stylesheet" href="' +
            href +
            '" integrity="' +
            sha384Integrity(css) +
            '" crossorigin="anonymous">',
        );
        expect(plan.edits[0]?.content).toContain(snippet.trim());
        if (selfHost)
          expect(plan.files).toContainEqual({ path: local, content: css });
      }
    },
  );

  it.each(["soft", "default"] as const)(
    "keeps %s after an interrupted run and skips the chooser on reruns",
    async (template) => {
      const { ports, files } = memoryPorts(site);
      const chooseTemplate = vi.fn(() => Promise.resolve(template));
      const options = { projectRoot: "/site", yes: false };
      await initializeProject({ ...ports, chooseTemplate }, options);
      expect(chooseTemplate).toHaveBeenCalledOnce();
      const before = new Map(files);
      files.delete(".opencookie-init.json");
      await initializeProject({ ...ports, chooseTemplate }, options);
      expect(files).toEqual(before);
      await initializeProject(
        { ...ports, chooseTemplate },
        { ...options, template: "minimal" },
      );
      expect(chooseTemplate).toHaveBeenCalledOnce();
      expect(ports.writeLine).toHaveBeenCalledWith(hint(template));
      expect(files).toEqual(before);
    },
  );

  it("resumes a bundled run from the first file it wrote", async () => {
    const fixture = memoryPorts({
      "package.json": packageJson({ react: "latest", vite: "latest" }),
      "src/main.tsx": reactEntrypoint,
    });
    const options = {
      projectRoot: "/app",
      yes: true,
      template: "minimal" as const,
    };
    const plan = await planInitialization(
      fixture.ports.fileSystem,
      "/app",
      options,
    );
    const first = plan.files.find(
      (file) => file.path !== ".opencookie-init.json",
    );
    if (!first) throw new Error("Missing first integration file.");
    fixture.files.set(first.path, first.content);
    const chooseTemplate = vi.fn(() => Promise.resolve("soft" as const));
    await initializeProject(
      { ...fixture.ports, chooseTemplate },
      { projectRoot: "/app", yes: false },
    );
    expect(chooseTemplate).not.toHaveBeenCalled();
    expect(fixture.files.get(first.path)).toContain("/templates/minimal.css");
  });

  it("preserves the built-in look when rerunning an older self-hosted site without flags", async () => {
    const { ports, files } = memoryPorts(site);
    const chooseTemplate = vi.fn(() => Promise.resolve("panel" as const));
    const local = {
      ...ports,
      chooseTemplate,
      loadVanillaBrowserAsset: () => Promise.resolve(asset),
    };
    await initializeProject(local, {
      projectRoot: "/site",
      yes: true,
      template: "default",
      selfHost: true,
    });
    const original = new Map(files);
    await initializeProject(local, {
      projectRoot: "/site",
      yes: false,
      template: "panel",
    });
    expect(ports.writeLine).toHaveBeenCalledWith(hint("default"));
    expect(chooseTemplate).not.toHaveBeenCalled();
    expect(files).toEqual(original);
  });

  it("cancels at end of input before confirming", async () => {
    const { ports, files } = memoryPorts(site);
    expect(
      await initializeProject(
        { ...ports, chooseTemplate: () => Promise.resolve(undefined) },
        { projectRoot: "/site", yes: false },
      ),
    ).toEqual({ status: "cancelled" });
    expect(ports.confirm).not.toHaveBeenCalled();
    expect(files.size).toBe(1);
  });
});
