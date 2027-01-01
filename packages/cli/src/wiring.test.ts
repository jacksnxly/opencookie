import { describe, expect, it, vi } from "vitest";

import {
  CliConflictError,
  initializeProject,
  runDoctor,
  type CliPorts,
  type FileSystemPort,
} from "./index.js";
import { PUBLISHED_LOADERS } from "./published-loaders.js";

interface WiringCase {
  readonly entryPath: string;
  readonly expected: readonly string[];
  readonly files: Readonly<Record<string, string>>;
  readonly name: string;
}

function manifest(dependencies: Readonly<Record<string, string>>): string {
  return JSON.stringify({ dependencies, packageManager: "pnpm@11.22.0" });
}

function fixturePorts(initial: Readonly<Record<string, string>>): {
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
    readFile: (path) => {
      const content = files.get(path);
      if (content === undefined)
        throw new Error(`Missing fixture file: ${path}`);
      return Promise.resolve(content);
    },
    replaceFile: (path, expected, content) => {
      if (files.get(path) !== expected) {
        return Promise.reject(new Error(`Concurrent fixture edit: ${path}`));
      }
      files.set(path, content);
      return Promise.resolve();
    },
    withLock: (_path, operation) => operation(),
    writeFile: (path, content) => {
      if (files.has(path)) {
        return Promise.reject(new Error(`Fixture overwrite: ${path}`));
      }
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

const wiringCases: readonly WiringCase[] = [
  {
    entryPath: "index.html",
    expected: [
      '<script defer src="https://cdn.jsdelivr.net/npm/@opencookie-dev/vanilla@0.8.0/dist/auto.iife.js" integrity="sha384-SeTAY5ZpQt/m8ioqivsLNFW9sJSwARV7RZhTCgV9ltVhS0pVGbfO0BF2RPk0ghni" crossorigin="anonymous" data-oc-policy-version="policy-1" data-oc-storage-key="opencookie.consent" data-oc-purpose-id="analytics" data-oc-purpose-label="Analytics" data-oc-purpose-description="Understand aggregate site usage."></script>',
      '<script type="text/plain" data-src="/opencookie-demo.js" data-oc-resource="opencookie-demo-script" data-oc-category="analytics"></script>',
      "</body>",
    ],
    files: {
      "index.html":
        "<!doctype html>\n<html><head></head><body><main>Home</main></body></html>\n",
    },
    name: "plain HTML",
  },
  {
    entryPath: "src/main.tsx",
    expected: [
      'import { OpenCookieRoot } from "./opencookie.js";',
      "<OpenCookieRoot>",
      "<App />",
    ],
    files: {
      "package.json": manifest({ react: "latest", vite: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.tsx": `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode><App /></StrictMode>,
);
`,
    },
    name: "React with Vite",
  },
  {
    entryPath: "src/main.ts",
    expected: [
      'import { initializeOpenCookie, openCookiePlugin } from "./opencookie.js";',
      ".use(openCookiePlugin)",
      "void initializeOpenCookie();",
    ],
    files: {
      "package.json": manifest({ vite: "latest", vue: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";

createApp(App).mount("#app");
`,
    },
    name: "Vue with Vite",
  },
  {
    entryPath: "app/layout.tsx",
    expected: [
      'import { OpenCookieRoot } from "./opencookie-provider";',
      "<OpenCookieRoot>{children}</OpenCookieRoot>",
    ],
    files: {
      "app/layout.tsx": `import type { ReactNode } from "react";

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
}
`,
      "app/page.tsx":
        "export default function Page() { return <main>Home</main>; }\n",
      "package.json": manifest({ next: "latest", react: "latest" }),
      "pnpm-lock.yaml": "",
    },
    name: "Next.js App Router",
  },
  {
    entryPath: "pages/_app.tsx",
    expected: [
      'import { OpenCookieRoot } from "../opencookie-provider";',
      "<OpenCookieRoot>",
      "<Component {...pageProps} />",
    ],
    files: {
      "package.json": manifest({ next: "latest", react: "latest" }),
      "pages/_app.tsx": `import type { AppProps } from "next/app";

export default function App({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />;
}
`,
      "pnpm-lock.yaml": "",
    },
    name: "Next.js Pages Router",
  },
  {
    entryPath: "nuxt.config.ts",
    expected: [
      "modules:",
      '"@opencookie-dev/nuxt"',
      'storeModule: "~~/opencookie-store"',
    ],
    files: {
      "nuxt.config.ts": `export default defineNuxtConfig({
  compatibilityDate: "2026-08-22",
});
`,
      "package.json": manifest({ nuxt: "^4.5.2" }),
      "pnpm-lock.yaml": "",
    },
    name: "Nuxt 3",
  },
  {
    entryPath: "src/routes/+layout.svelte",
    expected: [
      'import OpenCookieProvider from "../lib/OpenCookieProvider.svelte";',
      "<OpenCookieProvider>",
      "{@render children()}",
    ],
    files: {
      "package.json": manifest({ "@sveltejs/kit": "latest" }),
      "pnpm-lock.yaml": "",
      "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>

{@render children()}
`,
      "svelte.config.js": "export default {};\n",
    },
    name: "SvelteKit",
  },
  {
    entryPath: "astro.config.mjs",
    expected: [
      'import openCookie from "@opencookie-dev/astro";',
      "integrations:",
      'entrypoint: "/src/opencookie.client.ts"',
    ],
    files: {
      "astro.config.mjs": `import { defineConfig } from "astro/config";

export default defineConfig({});
`,
      "package.json": manifest({ astro: "latest" }),
      "pnpm-lock.yaml": "",
    },
    name: "Astro",
  },
  {
    entryPath: "src/main.tsx",
    expected: ["<CustomApp />"],
    files: {
      "package.json": manifest({ react: "latest", vite: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.tsx": `import { createRoot } from "react-dom/client";
function CustomApp() { return null; }
const example = "<App />";
createRoot(document.getElementById("root")!).render(<CustomApp />);
void example;
`,
    },
    name: "a React string decoy beside a custom renderer",
  },
  {
    entryPath: "src/main.ts",
    expected: ["app.mount"],
    files: {
      "package.json": manifest({ vite: "latest", vue: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";

const app = createApp(App);
app.mount("#app");
`,
    },
    name: "an assigned Vue app instance",
  },
  {
    entryPath: "src/main.ts",
    expected: ["app.mount"],
    files: {
      "package.json": manifest({ vite: "latest", vue: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";

const example = \`
createApp(App).mount("#app")
\`;
const app = createApp(App);
app.mount("#app");
void example;
`,
    },
    name: "a Vue template-literal decoy",
  },
  {
    entryPath: "src/main.ts",
    expected: ["app.mount"],
    files: {
      "package.json": manifest({ vite: "latest", vue: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";

const backtickPattern = /\`/;
const example = \`
createApp(App).mount("#app")
\`;
const app = createApp(App);
app.mount("#app");
void backtickPattern;
void example;
`,
    },
    name: "a Vue regex-before-template decoy",
  },
  {
    entryPath: "src/main.tsx",
    expected: ["<aside>Unexpected sibling</aside>"],
    files: {
      "package.json": manifest({ react: "latest", vite: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.tsx": `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode><App /><aside>Unexpected sibling</aside></StrictMode>,
);
`,
    },
    name: "a React StrictMode root with an extra sibling",
  },
  {
    entryPath: "src/main.tsx",
    expected: ["<App />"],
    files: {
      "package.json": manifest({ react: "latest", vite: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.tsx": `import { createRoot } from "react-dom/client";
function App() { return null; }
createRoot(document.getElementById("root")).render(<App />);
`,
    },
    name: "React App declared locally",
  },
  {
    entryPath: "src/main.ts",
    expected: [".use(openCookiePlugin)"],
    files: {
      "package.json": manifest({ vite: "latest", vue: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.ts": `import { createApp } from "vue";
const App = {};
createApp(App).mount("#app");
`,
    },
    name: "Vue App declared locally",
  },
];

const legacyAstroConfig = `// opencookie:init
import openCookie from "@opencookie-dev/astro";
// /opencookie:init
import { defineConfig } from "astro/config";

export default defineConfig({
  // opencookie:init
  integrations: [openCookie({ entrypoint: "/src/opencookie.client.ts" })],
  // /opencookie:init
});
`;

const legacyNextPagesGeneratedContent = `// opencookie:init:generated
import { OpenCookieRoot } from "./opencookie-provider.js";
// /opencookie:init
import type { AppProps } from "next/app";

export default function App({ Component, pageProps }: AppProps) {
  return (
    <OpenCookieRoot>
      <Component {...pageProps} />
    </OpenCookieRoot>
  );
}
`;

describe.each([
  {
    framework: "nuxt",
    define: "defineNuxtConfig",
    key: "modules",
    entry: '["@opencookie-dev/nuxt", { storeModule: "~~/opencookie-store" }]',
    others: '"@nuxt/image", "@nuxt/ui"',
    imports: "",
    addedImport: "",
    manual: '"@opencookie-dev/nuxt"',
  },
  {
    framework: "astro",
    define: "defineConfig",
    key: "integrations",
    entry: `openCookie({ entrypoint: "/src/opencookie.client.ts" }), { name: "opencookie:styles", hooks: { "astro:config:setup"({ injectScript }) { injectScript("page-ssr", 'import "/src/opencookie.styles.js";'); } } }`,
    others: "react(), sitemap()",
    imports: 'import { defineConfig } from "astro/config";\n',
    addedImport:
      '// opencookie:init:import\nimport openCookie from "@opencookie-dev/astro";\n// /opencookie:init:import\n',
    manual: "openCookie({})",
  },
])(
  "$framework config lists",
  ({ framework, define, key, entry, others, imports, addedImport, manual }) => {
    const options = { projectRoot: "/app", yes: true };
    const path = `${framework}.config.ts`;
    const config = (properties: string) =>
      `${imports}export default ${define}({\n  ${properties}\n});\n`;
    const list = (items: string) => config(`${key}: [${items}],`);
    const fixtureFor = (source: string, file = path) =>
      fixturePorts({
        [file]: source,
        "package.json": manifest({ [framework]: "4.5.2" }),
        "pnpm-lock.yaml": "",
      });
    const marked = (indent: string) =>
      `\n${indent}// opencookie:init:config\n${indent}${entry},\n${indent}// /opencookie:init:config`;

    it("inserts only the marked first element and required import", async () => {
      const fixture = fixtureFor(list(others));
      await initializeProject(fixture.ports, options);
      expect(fixture.files.get(path)).toBe(
        addedImport + list(`${marked("    ")}\n    ${others}`),
      );
    });

    it.each([
      "",
      "/* before */ item,",
      "\n    // keep\n    ...extras, enabled && plugin(),\n  ",
    ])("preserves the original list bytes for [%s]", async (items) => {
      const fixture = fixtureFor(list(items));
      await initializeProject(fixture.ports, options);
      const result = fixture.files.get(path) ?? "";
      const suffix = items.startsWith("\n")
        ? ""
        : items === ""
          ? "\n  "
          : "\n    ";
      expect(result).toBe(addedImport + list(marked("    ") + suffix + items));
      await expect(
        initializeProject(fixture.ports, options),
      ).resolves.toMatchObject({ status: "unchanged" });
    });

    it("preserves tabs, comments and CRLF including the import", async () => {
      const source = list("\n\t\t// first\n\t\titem,\n\t").replace("  ", "\t");
      const crlf = (text: string) => text.replaceAll("\n", "\r\n");
      const fixture = fixtureFor(crlf(source));
      await initializeProject(fixture.ports, options);
      expect(fixture.files.get(path)).toBe(
        crlf(addedImport + source.replace("[", "[" + marked("\t\t"))),
      );
    });

    it("recognizes the exact entry and the earlier whole property on rerun", async () => {
      for (const source of [list(others), config("other: true")]) {
        const fixture = fixtureFor(source);
        await initializeProject(fixture.ports, options);
        const before = new Map(fixture.files);
        await expect(
          initializeProject(fixture.ports, options),
        ).resolves.toMatchObject({ status: "unchanged" });
        expect(fixture.files).toEqual(before);
        expect(fixture.commands).toHaveLength(1);
      }
    });

    async function expectConflict(source: string) {
      const fixture = fixtureFor(source);
      const before = new Map(fixture.files);
      await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
        CliConflictError,
      );
      expect(fixture.files).toEqual(before);
      expect(fixture.commands).toHaveLength(0);
    }

    it.each(["items", "getItems()", "[item].filter(Boolean)"])(
      "refuses a list expression %s",
      async (value) => {
        await expectConflict(config(`${key}: ${value}`));
      },
    );

    it("refuses shorthand, computed and duplicate properties", async () => {
      for (const property of [
        key,
        `["${key}"]: []`,
        `${key}: [], ${key}: []`,
      ]) {
        await expectConflict(config(property));
      }
    });

    it("refuses unmanaged entries before and after init", async () => {
      await expectConflict(list(manual));
      await expectConflict(list(entry));
      await expectConflict(
        `import custom from "@opencookie-dev/${framework}";\n${list("custom()")}`,
      );
      const fixture = fixtureFor(list(others));
      await initializeProject(fixture.ports, options);
      const managed = fixture.files.get(path) ?? "";
      await expectConflict(managed.replace(others, manual));
    });

    it("accepts type imports from the adapter, also in a config wired earlier", async () => {
      for (const types of [
        `import type { Options } from "@opencookie-dev/${framework}";\n`,
        `import { type Options } from "@opencookie-dev/${framework}";\n`,
      ]) {
        for (const source of [list(others), config("other: true")]) {
          const fresh = fixtureFor(types + source);
          await initializeProject(fresh.ports, options);
          expect(fresh.files.get(path)).toContain(entry);

          const wired = fixtureFor(source);
          await initializeProject(wired.ports, options);
          const withTypes = types + (wired.files.get(path) ?? "");
          wired.files.set(path, withTypes);
          await expect(
            initializeProject(wired.ports, options),
          ).resolves.toMatchObject({ status: "unchanged" });
          expect(wired.files.get(path)).toBe(withTypes);
        }
      }
    });

    it("refuses an entry that reaches the list through a variable", async () => {
      const name = `"@opencookie-dev/${framework}"`;
      await expectConflict(`const consent = [${name}];\n${list("...consent")}`);
      await expectConflict(
        `const name = ${name};\nconst { default: consent } = await import(name);\n${list("consent({})")}`,
      );
    });

    it("ignores the package name in unrelated settings", async () => {
      const setting = `vite: { ssr: { noExternal: ["@opencookie-dev/${framework}"] } },`;
      for (const source of [
        config(`${key}: [${others}],\n  ${setting}`),
        config(setting),
      ]) {
        const fixture = fixtureFor(source);
        await initializeProject(fixture.ports, options);
        expect(fixture.files.get(path)).toContain(entry);
        await expect(
          initializeProject(fixture.ports, options),
        ).resolves.toMatchObject({ status: "unchanged" });
      }
    });

    it("accepts a quoted property name", async () => {
      const fixture = fixtureFor(config(`"${key}": [${others}],`));
      await initializeProject(fixture.ports, options);
      expect(fixture.files.get(path)).toBe(
        addedImport + config(`"${key}": [${marked("    ")}\n    ${others}],`),
      );
      await expect(
        initializeProject(fixture.ports, options),
      ).resolves.toMatchObject({ status: "unchanged" });
    });

    it("keeps a hashbang first and a multiline expression intact", async () => {
      const hashbang = "#!/usr/bin/env node\n";
      const fixture = fixtureFor(hashbang + list(others));
      await initializeProject(fixture.ports, options);
      expect(fixture.files.get(path)).toBe(
        hashbang + addedImport + list(`${marked("    ")}\n    ${others}`),
      );
      if (framework === "astro") {
        const expression = `"text"\n  .trim();\n${list(others)}`;
        const real = fixtureFor(expression);
        await initializeProject(real.ports, options);
        expect(real.files.get(path)).toContain(
          addedImport + '"text"\n  .trim();',
        );
      }
    });

    it("refuses damaged markers, changed entries and markers on another list", async () => {
      const fixture = fixtureFor(list(others));
      await initializeProject(fixture.ports, options);
      const managed = fixture.files.get(path) ?? "";
      await expectConflict(managed.replace("// /opencookie:init:config", ""));
      await expectConflict(managed.replace(":init:config", ":init:other"));
      await expectConflict(
        managed.replace(entry, entry.replace("opencookie", "custom")),
      );
      await expectConflict(
        managed.replace(`${key}: [`, `${key}: [], other: [`),
      );
      await expectConflict(managed.replace(`${key}: [`, `${key}: [item,`));
    });

    it("leaves files intact on install failure, retries and supports the usual operator checks", async () => {
      const fixture = fixtureFor(list(others));
      const before = new Map(fixture.files);
      vi.spyOn(fixture.ports.command, "run").mockRejectedValueOnce(
        new Error("install failed"),
      );
      await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
        "Init wrote nothing",
      );
      expect(fixture.files).toEqual(before);
      await initializeProject(fixture.ports, options);
      const wired = new Map(fixture.files);
      await expect(
        initializeProject(fixture.ports, { ...options, selfHost: true }),
      ).rejects.toThrow("--self-host");
      const result = await runDoctor(fixture.ports);
      expect(result.diagnostics.map(({ code }) => code)).toContain(
        "no-policy-published",
      );
      expect(fixture.files).toEqual(wired);
      expect(fixture.commands).toHaveLength(1);
    });

    it.each(["ts", "js", "mjs"])(
      "wires and reruns a .%s config",
      async (extension) => {
        const file = `${framework}.config.${extension}`;
        const fixture = fixtureFor(list(others), file);
        await initializeProject(fixture.ports, options);
        expect(fixture.files.get(file)).toContain(entry);
        await expect(
          initializeProject(fixture.ports, options),
        ).resolves.toMatchObject({ status: "unchanged" });
      },
    );
  },
);

const renderImport = 'import { createRoot } from "react-dom/client";\n';
const appImport = 'import { createApp } from "vue";\n';
const page = "<Component {...pageProps} locale={locale} />";
const layoutStart = "export default function Layout({ children }) {";
const pagesStart = "export default function App({ Component, pageProps }) {";
const appBody = "<Providers><Header />{children}</Providers><Footer />";
const pagesTree = `<Provider><Header />${page}</Provider>`;
const wrap = (jsx: string) => `<OpenCookieRoot>${jsx}</OpenCookieRoot>`;

interface ExistingEntry {
  readonly path: string;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly line: string;
  readonly place: string;
  readonly cases: readonly [[string, string], ...[string, string][]];
  readonly conflicts: readonly string[];
  readonly manual: string;
}

describe.each<ExistingEntry>([
  {
    path: "src/main.tsx",
    dependencies: { react: "latest", vite: "latest" },
    line: 'import { OpenCookieRoot } from "./opencookie.js";',
    place: "render",
    cases: [
      [
        `${renderImport}createRoot(el).render(<BrowserRouter>\n\t<Routes />\n</BrowserRouter>);`,
        "<BrowserRouter>\n\t<Routes />\n</BrowserRouter>",
      ],
      [
        `${renderImport}const root = createRoot(el);\nroot.render(<RouterProvider router={router} />);`,
        "<RouterProvider router={router} />",
      ],
      [
        `${renderImport}createRoot(el).render(<><Header /><Main /></>);`,
        "<><Header /><Main /></>",
      ],
      [
        `${renderImport}import App from "./App";\ncreateRoot(el).render(<StrictMode><App /></StrictMode>);`,
        "<StrictMode><App /></StrictMode>",
      ],
    ],
    conflicts: [
      `${renderImport}createRoot(a).render(<A />); createRoot(b).render(<B />);`,
      `${renderImport}const root = createRoot(el); root.render(<A />); root.render(<B />);`,
      `${renderImport}start(() => createRoot(el).render(<A />));`,
      `${renderImport}createRoot(el).render(<Other><OpenCookieRoot><A /></OpenCookieRoot></Other>);`,
      `${renderImport}import { OpenCookieProvider as Root } from "@opencookie-dev/react"; createRoot(el).render(<Root><A /></Root>);`,
    ],
    manual: `${renderImport}start(() => createRoot(el).render(${wrap("<A />")}));`,
  },
  {
    path: "src/main.ts",
    dependencies: { vue: "latest", vite: "latest" },
    line: 'import { initializeOpenCookie, openCookiePlugin } from "./opencookie.js";',
    place: ".mount",
    cases: [
      [
        `${appImport}createApp(Site).use(router).mount(target);`,
        "createApp(Site)",
      ],
      [
        `${appImport}const app = createApp(Shell, props)\napp.use(pinia)\napp.use(router).mount('#main')`,
        "createApp(Shell, props)",
      ],
      [
        `${appImport}const app = createApp(Root).use(store)\n// preserve\napp.mount(el);`,
        "createApp(Root)",
      ],
      [
        `${appImport}import App from "./App.vue";\ncreateApp(App).mount("#app");`,
        "createApp(App)",
      ],
    ],
    conflicts: [
      `${appImport}createApp(A).mount(a); createApp(B).mount(b);`,
      `${appImport}const app = createApp(A); app.mount(a); app.mount(b);`,
      `${appImport}const app = createApp(A); ready.then(() => app.mount(el));`,
      `${appImport}const app = createApp(A); await ready; app.mount(el);`,
      `${appImport}createApp(A).use(openCookiePlugin).mount(el);`,
      `${appImport}createApp(A).mount(el); const initializeOpenCookie = start;`,
    ],
    manual: `${appImport}ready.then(() => { createApp(A).use(openCookiePlugin).mount(el); void initializeOpenCookie(); });`,
  },
  {
    path: "app/layout.tsx",
    dependencies: { next: "latest", react: "latest" },
    line: 'import { OpenCookieRoot } from "./opencookie-provider";',
    place: "<body>",
    cases: [
      [
        `${layoutStart} return <html><body className={font}>\n\t${appBody}\n</body></html>; }`,
        `\n\t${appBody}\n`,
      ],
      [
        `export default ({children}) => <body><Shell>{children}</Shell></body>`,
        "<Shell>{children}</Shell>",
      ],
      [`${layoutStart} return <body>{children}</body>; }`, "{children}"],
    ],
    conflicts: [
      `${layoutStart} if (!children) return null; return <body>{children}</body>; }`,
      `${layoutStart} return ok ? <body>{children}</body> : null; }`,
      `${layoutStart} return <><body>{children}</body><body /></>; }`,
      `${layoutStart} return <body>{children}{children}</body>; }`,
      `${layoutStart} return <body>{ok && <Box>{children}</Box>}</body>; }`,
    ],
    manual: `${layoutStart} if (!children) return null; return <body>${wrap(appBody)}</body>; }`,
  },
  {
    path: "pages/_app.tsx",
    dependencies: { next: "latest", react: "latest" },
    line: 'import { OpenCookieRoot } from "../opencookie-provider";',
    place: "Component",
    cases: [
      [`${pagesStart} return (${pagesTree}); }`, pagesTree],
      [
        `export default ({ Component, pageProps }) => <>${page}<Footer /></>`,
        `<>${page}<Footer /></>`,
      ],
      [
        `const App = ({ Component, pageProps }) => { return ${pagesTree}; };\nexport default App;`,
        pagesTree,
      ],
      [
        `${pagesStart} return <Component {...pageProps} />; }`,
        "<Component {...pageProps} />",
      ],
    ],
    conflicts: [
      `${pagesStart} if (loading) return null; return ${page}; }`,
      `${pagesStart} return ok ? ${page} : null; }`,
      `${pagesStart} return <Provider>{ok && ${page}}</Provider>; }`,
      `${pagesStart} return <>${page}${page}</>; }`,
      `${pagesStart} return <Component />; }`,
    ],
    manual: `${pagesStart} if (loading) return null; return ${wrap(pagesTree)}; }`,
  },
])(
  "$path in an existing project",
  ({ path, dependencies, line, place, cases, conflicts, manual }) => {
    const options = { projectRoot: "/app", yes: true };
    const fixtureFor = (source: string) =>
      fixturePorts({
        "package.json": manifest(dependencies),
        "pnpm-lock.yaml": "",
        ...(path.startsWith("app/") ? { "app/page.tsx": "" } : {}),
        [path]: source,
      });

    it.each(cases)(
      "keeps the original bytes and wires once for %s",
      async (source, target) => {
        const crlf = (text: string) =>
          source.includes("\n") ? text.replaceAll("\n", "\r\n") : text;
        const fixture = fixtureFor(crlf(source));
        const marker = `// opencookie:init:import\n${line}\n// /opencookie:init:import\n`;
        const wrapped =
          path === "src/main.ts"
            ? `${target}.use(openCookiePlugin)`
            : path.startsWith("app/")
              ? wrap(target)
              : path.startsWith("pages/")
                ? wrap(`\n      ${target}\n    `)
                : wrap(`\n    ${target}\n  `);
        const after =
          source.replace(target, wrapped) +
          (path === "src/main.ts" ? "\nvoid initializeOpenCookie();" : "");
        await initializeProject(fixture.ports, options);
        expect(fixture.files.get(path)).toBe(crlf(marker + after));
        const snapshot = new Map(fixture.files);
        expect((await initializeProject(fixture.ports, options)).status).toBe(
          "unchanged",
        );
        expect(fixture.files).toEqual(snapshot);
        expect(fixture.commands).toHaveLength(1);
      },
    );

    it.each([
      ...conflicts,
      "export default (",
      "const " +
        (path === "src/main.ts" ? "openCookiePlugin" : "OpenCookieRoot") +
        " = 1;\n" +
        cases[0][0],
    ])("gives a specific hint before installation for %s", async (source) => {
      const fixture = fixtureFor(source);
      const snapshot = new Map(fixture.files);
      const attempt = initializeProject(fixture.ports, options);
      await expect(attempt).rejects.toThrow(CliConflictError);
      const message = await attempt.catch((error: unknown) =>
        error instanceof Error ? error.message : "",
      );
      for (const fragment of [
        path,
        line,
        place,
        "run init again",
        path === "src/main.ts" ? ".use(openCookiePlugin)" : "<OpenCookieRoot>",
      ]) {
        expect(message).toContain(fragment);
      }
      expect(fixture.files).toEqual(snapshot);
      expect(fixture.commands).toHaveLength(0);
    });

    it("accepts the hand edit from the hint and leaves it alone", async () => {
      const fixture = fixtureFor(
        manual.replaceAll(
          /<\/?OpenCookieRoot>|\.use\(openCookiePlugin\)|void initializeOpenCookie\(\);/gu,
          "",
        ),
      );
      await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
        line,
      );
      const wired = `${line}\n${manual}`;
      fixture.files.set(path, wired);
      expect((await initializeProject(fixture.ports, options)).status).toBe(
        "initialized",
      );
      expect(fixture.files.get(path)).toBe(wired);
      expect((await initializeProject(fixture.ports, options)).status).toBe(
        "unchanged",
      );
      expect(fixture.files.get(path)).toBe(wired);
      expect(fixture.commands).toHaveLength(1);
    });
  },
);

const clientImport = 'import ReactDOM from "react-dom/client";\n';
const reactRoot = 'import { OpenCookieRoot } from "./opencookie.js";';
const layoutRoot = 'import { OpenCookieRoot } from "./opencookie-provider";';
const pagesRoot = 'import { OpenCookieRoot } from "../opencookie-provider";';
const pluginImport =
  'import { initializeOpenCookie, openCookiePlugin } from "./opencookie.js";';
const moduleScript = '<script type="module" src="/src/index.tsx"></script>';
const layoutCall = "getLayout(<Component {...pageProps} />)";
const layoutFunction =
  "export default function App({ Component, pageProps }) { const getLayout = Component.getLayout ?? ((page) => page);";
const pagesWithLayout = `${layoutFunction} return ${layoutCall}; }`;
const readyApp = `${appImport}const app = createApp(App).use(router);\nrouter.isReady().then(() => app.mount("#app"));`;
const propsLayout =
  'export default async function Layout(props: { children: React.ReactNode }) { return <html lang="en"><body>{props.children}</body></html>; }';
const defaultDom = `${clientImport}ReactDOM.createRoot(el).render(<React.StrictMode><App /></React.StrictMode>);`;
const starDom = `import * as ReactDOM from "react-dom/client";\nconst root = ReactDOM.createRoot(el); root.render(<App />);`;

const keptMessage = (path: string) =>
  `Kept your own wiring in ${path}. Build the site and check that the window appears.`;

describe("entry review", () => {
  const react = "src/main.tsx",
    vue = "src/main.ts",
    app = "app/layout.tsx",
    pages = "pages/_app.tsx";
  const fixtureFor = (path: string, source: string) =>
    fixturePorts({
      "package.json": manifest(
        path === react
          ? { react: "latest", vite: "latest" }
          : path === vue
            ? { vue: "latest", vite: "latest" }
            : { react: "latest", next: "latest" },
      ),
      "pnpm-lock.yaml": "",
      ...(path === app ? { "app/page.tsx": "" } : {}),
      [path]: source,
    });
  const options = { projectRoot: "/app", yes: true };
  it.each([
    [
      react,
      reactRoot + "\nrender(<OpenCookieRoot><App /></OpenCookieRoot>);",
      "src/opencookie.tsx",
    ],
    [
      vue,
      pluginImport + "\nregister(openCookiePlugin); initializeOpenCookie();",
      "src/opencookie.ts",
    ],
    [
      app,
      layoutRoot +
        "\n" +
        propsLayout.replace("{props.children}", wrap("{props.children}")),
      "app/opencookie-provider.tsx",
    ],
    [
      pages,
      pagesRoot +
        "\n" +
        pagesWithLayout.replace(layoutCall, wrap(`{${layoutCall}}`)),
      "opencookie-provider.tsx",
    ],
  ])(
    "keeps %s and loads its template through the imported module",
    async (path, source, entry) => {
      const site = fixtureFor(path, source);
      await initializeProject(site.ports, options);
      expect(site.files.get(path)).toBe(source);
      expect(site.files.get(entry)).toContain(
        'import "@opencookie-dev/vanilla/templates/panel.css";',
      );
      expect(site.ports.writeLine).toHaveBeenCalledWith(keptMessage(path));
      const before = new Map(site.files);
      await initializeProject(site.ports, { ...options, template: "soft" });
      expect(site.files).toEqual(before);
      expect(site.ports.writeLine).toHaveBeenCalledWith(
        "Template: panel. To switch, see https://docs.opencookie.dev/recipes/a11y-i18n-theming/#choose-a-window",
      );
    },
  );

  it("ignores an unrelated import path containing the provider name", async () => {
    const project = fixtureFor(
      react,
      'import "./opencookie-provider-demo.css";\n' +
        renderImport +
        "createRoot(el).render(<App />);",
    );
    await initializeProject(project.ports, options);
    expect(project.files.get(react)).toContain("<OpenCookieRoot>");
  });

  it("replaces a hand-wired template rather than stacking imports", async () => {
    const site = fixtureFor(
      react,
      reactRoot + "\nrender(<OpenCookieRoot><App /></OpenCookieRoot>);",
    );
    await initializeProject(site.ports, options);
    site.files.delete(".opencookie-init.json");

    await initializeProject(site.ports, { ...options, template: "soft" });
    expect(site.ports.writeLine).toHaveBeenCalledWith(
      'In src/opencookie.tsx, replace import "@opencookie-dev/vanilla/templates/panel.css"; with import "@opencookie-dev/vanilla/templates/soft.css";',
    );
  });

  it("names the requested import for a hand-wired provider before the first record", async () => {
    const source =
      reactRoot + "\nrender(<OpenCookieRoot><App /></OpenCookieRoot>);";
    const site = fixtureFor(react, source);
    const old = fixtureFor(react, source);
    await initializeProject(old.ports, { ...options, template: "default" });
    const own = old.files.get("src/opencookie.tsx") ?? "";
    expect(own).toContain("createOpenCookieBrowserBinding");
    site.files.set("src/opencookie.tsx", own);
    await initializeProject(site.ports, { ...options, template: "soft" });
    expect(site.files.get("src/opencookie.tsx")).toBe(own);
    expect(site.ports.writeLine).toHaveBeenCalledWith(
      expect.stringContaining(
        'import "@opencookie-dev/vanilla/templates/soft.css";',
      ),
    );
    expect(site.ports.writeLine).toHaveBeenCalledWith(
      expect.stringContaining("src/opencookie.tsx"),
    );
  });

  it("explains how to style a retained provider without editing it", async () => {
    const source =
      reactRoot + "\nrender(<OpenCookieRoot><App /></OpenCookieRoot>);";
    const site = fixtureFor(react, source);
    await initializeProject(site.ports, options);
    site.files.set(
      "src/opencookie.tsx",
      'export { OpenCookieRoot } from "./custom";',
    );
    const before = new Map(site.files);
    await initializeProject(site.ports, { ...options, template: "soft" });
    expect(site.files).toEqual(before);
    expect(site.ports.writeLine).toHaveBeenCalledWith(
      "Template: default. To switch, see https://docs.opencookie.dev/recipes/a11y-i18n-theming/#choose-a-window",
    );
  });

  const marker = (line: string) =>
    `// opencookie:init:import\n${line}\n// /opencookie:init:import\n`;
  const assertion = "const Root = <Component>App;";
  const tsEntry = `${appImport}${assertion}\ncreateApp(Root).mount('#app');`;
  const layout =
    "export default function Layout({ children }) { const [n] = useState(0); return <html><body><header>{n}</header>{children}</body></html>; }";
  const render = `${renderImport}createRoot(el).render(<App />);`;
  const mount = `${appImport}const app = createApp(App);\n`;
  const layoutResult = wrap(`{${layoutCall}}`);
  it.each([
    [
      "2 same-line client",
      app,
      '"use client"; import {useState} from "react";\n' + layout,
      '"use client"; ',
    ],
    [
      "2 trailing comment",
      app,
      '"use strict"; "use client" // keep\r\nimport {useState} from "react";\r\n' +
        layout,
      '"use strict"; "use client" // keep\r\n',
    ],
    [
      "2 block comment",
      react,
      '"use client"; /* keep */ ' + render,
      '"use client"; /* keep */ ',
    ],
    ["6 angle assertion", vue, tsEntry, assertion],
    [
      "10 exported root",
      react,
      `${renderImport}export const root = createRoot(el); root.render(<App />);`,
      "export const root = createRoot(el);",
    ],
    [
      "11 React parameter",
      react,
      `function preview(el,createRoot){return createRoot(el)}\n${render}`,
      "function preview(el,createRoot){return createRoot(el)}",
    ],
    [
      "11 Vue parameter",
      vue,
      `function preview(createApp){return createApp(Other)}\n${mount}app.mount(el);`,
      "function preview(createApp){return createApp(Other)}",
    ],
    [
      "12 exported mount",
      vue,
      mount + "export const vm = app.mount('#app');",
      "export const vm = app.mount('#app');\nvoid initializeOpenCookie();",
    ],
    [
      "12 saved mount",
      vue,
      mount + "const vm = app.mount(el);\nnext(vm)",
      "const vm = app.mount(el);\nvoid initializeOpenCookie();\nnext(vm)",
    ],
  ])("edits %s once", async (_name, path, source, fragment) => {
    const fixture = fixtureFor(path, source);
    await initializeProject(fixture.ports, options);
    const changed = fixture.files.get(path) ?? "";
    expect(changed).toContain(fragment);
    if (_name.startsWith("2 "))
      expect(changed.startsWith(fragment + "// opencookie:init:import")).toBe(
        true,
      );
    expect(changed).toContain(
      path === vue ? ".use(openCookiePlugin)" : "<OpenCookieRoot>",
    );
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get(path)).toBe(changed);
    expect(fixture.ports.writeLine).not.toHaveBeenCalledWith(
      expect.stringContaining("Kept your own"),
    );
  });
  const header = wrap("<App />");
  it.each([
    [
      "3 React preview",
      react,
      `${reactRoot}\n${renderImport}createRoot(el).render(<main data-preview={${header}}><App/></main>);`,
    ],
    [
      "3 Pages preview",
      pages,
      `${pagesRoot}\n${pagesStart}return <main data-preview={${header}}>${page}</main>}`,
    ],
    [
      "4 callback factory",
      vue,
      `${pluginImport}\n${appImport}function preview(createApp){createApp(App).use(openCookiePlugin).mount(el)} createApp(App).mount(el); void initializeOpenCookie();`,
    ],
    [
      "5 marked getLayout",
      pages,
      marker(pagesRoot) + pagesWithLayout.replace(layoutCall, layoutResult),
    ],
    [
      "6 edited angle assertion",
      vue,
      pluginImport +
        "\n" +
        tsEntry.replace(
          "createApp(Root)",
          "createApp(Root).use(openCookiePlugin)",
        ) +
        "\nvoid initializeOpenCookie();",
    ],
    [
      "8 two returns",
      pages,
      `${pagesRoot}\n${pagesStart}if (loading) return ${wrap("<Loading />")}; return ${wrap(page)};}`,
    ],
    [
      "9 assigned layout",
      app,
      `${layoutRoot}\nexport default function Layout({children}){const doc=<html><body>${wrap("{children}")}</body></html>;return doc}`,
    ],
    [
      "alias",
      react,
      'import { OpenCookieRoot as Shell } from "./opencookie.js";\nconst render = () => <Shell><App /></Shell>;',
    ],
    [
      "aliased Vue",
      vue,
      'import {openCookiePlugin as plugin, initializeOpenCookie as start} from "./opencookie.js"; register(plugin); start();',
    ],
  ])("keeps %s and asks for a build check", async (_name, path, source) => {
    const fixture = fixtureFor(path, source);
    for (const status of ["initialized", "unchanged"]) {
      expect((await initializeProject(fixture.ports, options)).status).toBe(
        status,
      );
      expect(fixture.files.get(path)).toBe(source);
      expect(fixture.ports.writeLine).toHaveBeenCalledWith(keptMessage(path));
      expect(fixture.ports.writeLine).not.toHaveBeenCalledWith(
        expect.stringContaining("already wired"),
      );
      vi.mocked(fixture.ports.writeLine).mockClear();
    }
    expect(fixture.commands).toHaveLength(1);
  });
  it.each([
    [
      react,
      reactRoot + '\n// OpenCookieRoot\nconst demo="OpenCookieRoot";',
      "OpenCookieRoot",
      reactRoot + "\nroot.render(" + header + ");",
    ],
    [
      vue,
      'import {openCookiePlugin} from "./opencookie.js"; app.use(openCookiePlugin);',
      "initializeOpenCookie",
      pluginImport + "\napp.use(openCookiePlugin); initializeOpenCookie();",
    ],
    [
      vue,
      pluginImport + "\napp.use(openCookiePlugin); // initializeOpenCookie()",
      "initializeOpenCookie",
      pluginImport + "\napp.use(openCookiePlugin); initializeOpenCookie();",
    ],
    [
      pages,
      marker(pagesRoot) + marker(pagesRoot) + pagesWithLayout,
      "marker",
      pagesRoot + "\n" + pagesWithLayout.replace(layoutCall, layoutResult),
    ],
    [
      pages,
      marker(pagesRoot).replace("// /opencookie:init:import", "") +
        pagesWithLayout,
      "marker",
      pagesRoot + "\n" + pagesWithLayout.replace(layoutCall, layoutResult),
    ],
  ])(
    "refuses %s, names the missing part and accepts the repair for %s",
    async (path, source, detail, corrected) => {
      const fixture = fixtureFor(path, source);
      const snapshot = new Map(fixture.files);
      const attempt = initializeProject(fixture.ports, options);
      await expect(attempt).rejects.toThrow(detail);
      await expect(attempt).rejects.toThrow("run init again");
      expect(fixture.commands).toHaveLength(0);
      expect(fixture.files).toEqual(snapshot);
      fixture.files.set(path, corrected);
      await initializeProject(fixture.ports, options);
      expect(fixture.files.get(path)).toBe(corrected);
      expect(fixture.ports.writeLine).toHaveBeenCalledWith(keptMessage(path));
    },
  );
});

describe("entry discovery and manual setup", () => {
  const options = { projectRoot: "/app", yes: true };
  const reactPath = "src/main.tsx";
  const vuePath = "src/main.ts";
  const appPath = "app/layout.tsx";
  const pagesPath = "pages/_app.tsx";
  const project = (path: string, source: string, html?: string) => {
    const dependencies: Record<string, string> = path.startsWith("src/")
      ? { vite: "latest", [path.endsWith(".ts") ? "vue" : "react"]: "latest" }
      : { next: "latest", react: "latest" };
    return fixturePorts({
      "package.json": manifest(dependencies),
      "pnpm-lock.yaml": "",
      ...(path === appPath ? { "app/page.tsx": "" } : {}),
      ...(html === undefined ? {} : { "index.html": html }),
      [path]: source,
    });
  };

  it.each([
    [
      "react-dom-default",
      reactPath,
      defaultDom,
      "<React.StrictMode><App /></React.StrictMode>",
    ],
    ["react-dom-star", reactPath, starDom, "<App />"],
    [
      "react-if",
      reactPath,
      `${renderImport}if (!el) throw Error(); createRoot(el).render(<App />);`,
      "<App />",
    ],
    [
      "renamed import",
      reactPath,
      'import { createRoot as makeRoot } from "react-dom/client"; makeRoot(el).render(<App />);',
      "<App />",
    ],
    ["next-app-props", appPath, propsLayout, "{props.children}"],
    [
      "next-app-async",
      appPath,
      "export default async function Layout({ children }) { const lang = await getLocale(); return <html lang={lang}><body>{children}</body></html>; }",
      "{children}",
    ],
  ])("wires %s once", async (_name, path, source, target) => {
    const fixture = project(path, source);
    await initializeProject(fixture.ports, options);
    const wrapper = wrap(path === appPath ? target : `\n    ${target}\n  `);
    expect(fixture.files.get(path)).toBe(
      `// opencookie:init:import\n${path === appPath ? layoutRoot : reactRoot}\n// /opencookie:init:import\n${source.replace(target, wrapper)}`,
    );
    const before = new Map(fixture.files);
    await initializeProject(fixture.ports, options);
    expect(fixture.files).toEqual(before);
    expect(fixture.commands).toHaveLength(1);
  });

  it.each([
    [
      "next-pages-layout",
      pagesPath,
      pagesWithLayout,
      pagesRoot,
      "{getLayout(",
      `${layoutFunction} return ${wrap(`{${layoutCall}}`)}; }`,
    ],
    [
      "vue-ready",
      vuePath,
      readyApp,
      pluginImport,
      "callback",
      `${appImport}const app = createApp(App).use(openCookiePlugin).use(router);\nrouter.isReady().then(() => {app.mount("#app"); void initializeOpenCookie();});`,
    ],
    [
      "react-index",
      "src/index.tsx",
      `${renderImport}createRoot(el).render(<App />);`,
      reactRoot,
      "src/main.jsx",
      `${renderImport}createRoot(el).render(${wrap("<App />")});`,
    ],
    [
      "custom layout",
      appPath,
      propsLayout.replace("props.children", "props.children ?? null"),
      layoutRoot,
      "<body>",
      propsLayout.replace("{props.children}", wrap("{props.children ?? null}")),
    ],
  ])(
    "refuses %s, then accepts the hand edit from the hint twice",
    async (_name, path, source, line, detail, manual) => {
      const fixture = project(path, source);
      const snapshot = new Map(fixture.files);
      const attempt = initializeProject(fixture.ports, options);
      await expect(attempt).rejects.toThrow(detail);
      expect(fixture.files).toEqual(snapshot);
      expect(fixture.commands).toHaveLength(0);
      if (path === "src/index.tsx") {
        await expect(attempt).rejects.toThrow(/entry file.*not found/iu);
        await expect(attempt).rejects.not.toThrow("overwrite");
        fixture.files.set("index.html", moduleScript);
      } else await expect(attempt).rejects.toThrow(line);
      const wired = line + "\n" + manual;
      fixture.files.set(path, wired);
      for (const status of ["initialized", "unchanged"]) {
        expect((await initializeProject(fixture.ports, options)).status).toBe(
          status,
        );
        expect(fixture.files.get(path)).toBe(wired);
      }
      expect(fixture.commands).toHaveLength(1);
    },
  );

  it.each([
    [reactPath, reactRoot, defaultDom.replace("<App />", wrap("<App />"))],
    [
      vuePath,
      pluginImport,
      `${appImport}ready.then(()=>{const app=createApp(Site); app.use(openCookiePlugin); app.mount(el); void initializeOpenCookie();});`,
    ],
    [
      pagesPath,
      pagesRoot,
      `export default function App({ Component, pageProps }) { if (!Component) return null; return hasLayout ? ${wrap(`{${layoutCall}}`)} : null; }`,
    ],
    [reactPath, reactRoot, starDom.replace("<App />", wrap("<App />"))],
    [
      appPath,
      layoutRoot,
      propsLayout.replace("{props.children}", wrap("{props.children}")),
    ],
    [
      pagesPath,
      pagesRoot,
      pagesWithLayout.replace(layoutCall, wrap(`{${layoutCall}}`)),
    ],
    [
      pagesPath,
      pagesRoot,
      `export default () => <Shell>${wrap("<Page />")}</Shell>`,
    ],
    [reactPath, reactRoot, `root.render(<Shell>${wrap("<App />")}</Shell>);`],
    [
      vuePath,
      pluginImport,
      `${appImport}const app=createApp(Site); app.use(store); app.use(openCookiePlugin); app.mount(el); initializeOpenCookie();`,
    ],
  ])(
    "recognizes a manual import and wrapper in %s with %s and %s",
    async (path, line, source) => {
      const wired = line + "\n" + source;
      const fixture = project(path, wired);
      await initializeProject(fixture.ports, options);
      expect(fixture.files.get(path)).toBe(wired);
    },
  );

  it.each([
    "const flags = { OpenCookieRoot: false }",
    "const flag = obj.OpenCookieRoot",
    "switch(mode){default:const OpenCookieRoot=Identity; root.render(<OpenCookieRoot><App/></OpenCookieRoot>)}",
    "function f(){ if(x){ var OpenCookieRoot = Identity } use(OpenCookieRoot) }",
    "function f({item:OpenCookieRoot}) {use(OpenCookieRoot)}",
    "function f(){ for(let OpenCookieRoot of items) use(OpenCookieRoot) }",
    "const C=class OpenCookieRoot { x=OpenCookieRoot }",
    "type Flag = typeof OpenCookieRoot",
    "OpenCookieRoot: break OpenCookieRoot",
    "try{} catch(OpenCookieRoot){report(OpenCookieRoot)}",
    "function start(OpenCookieRoot){root.render(<OpenCookieRoot/>)}",
    "function start(){const OpenCookieRoot = Other; return <OpenCookieRoot/>}",
    "const item=<UI.OpenCookieRoot/>",
    "const item=<App OpenCookieRoot/>",
    "export type { OpenCookieRoot }",
    "for(const OpenCookieRoot of items) use(OpenCookieRoot)",
    "const C=class OpenCookieRoot { x=OpenCookieRoot }",
  ])("rejects a non-reference or a shadowed name in %s", async (code) => {
    const fixture = project(
      reactPath,
      reactRoot + "\n" + code + "; root.render(<App/>);",
    );
    await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
      "Import and use OpenCookieRoot",
    );
    expect(fixture.commands).toHaveLength(0);
  });

  it.each([
    "function f(){try{read()}catch(OpenCookieRoot){log(OpenCookieRoot)} return <OpenCookieRoot/>}",
    "function f(){ {let OpenCookieRoot=Other;} return <OpenCookieRoot/>}",
    "function f(){for(const OpenCookieRoot of items) log(OpenCookieRoot); return <OpenCookieRoot/>}",
    "function f(){switch(id){case 0:let OpenCookieRoot=Other} return <OpenCookieRoot/>}",
    "function f(){function OpenCookieRoot(){} } use(OpenCookieRoot)",
    "function f(){ function g(){ var OpenCookieRoot } return <OpenCookieRoot/>}",
    "function f(x=OpenCookieRoot){ var OpenCookieRoot; }",
    "function f(){while(OpenCookieRoot) break;}",
    "const {x=OpenCookieRoot}=opts",
    "const props={OpenCookieRoot}; use(props)",
    "const props={ [OpenCookieRoot]: true }",
    "function f(){ return <OpenCookieRoot/> }",
    "function f(){return <OpenCookieRoot.Controls/>}",
    "const alias=OpenCookieRoot as unknown",
    "try{}catch(OpenCookieRoot){log(OpenCookieRoot)} use(OpenCookieRoot)",
  ])("keeps a value reference in %s", async (code) => {
    const fixture = project(reactPath, reactRoot + "\n" + code);
    await initializeProject(fixture.ports, options);
    expect(fixture.ports.writeLine).toHaveBeenCalledWith(
      keptMessage(reactPath),
    );
  });

  it("accepts a Vue plugin as a default value", async () => {
    const fixture = project(
      vuePath,
      pluginImport +
        "\n" +
        appImport +
        "function boot(plugin = openCookiePlugin) { const app = createApp(Site); app.use(plugin); app.mount(el); void initializeOpenCookie(); } boot();",
    );
    await initializeProject(fixture.ports, options);
    expect(fixture.ports.writeLine).toHaveBeenCalledWith(keptMessage(vuePath));
  });
  it("uses the imported provider after a layout catch", async () => {
    const fixture = project(
      appPath,
      layoutRoot +
        "\nexport default function Layout({children}) {try { readSettings(); } catch (OpenCookieRoot) { console.error(OpenCookieRoot); } return <html><body><OpenCookieRoot>{children}</OpenCookieRoot></body></html>}",
    );
    await initializeProject(fixture.ports, options);
    expect(fixture.ports.writeLine).toHaveBeenCalledWith(keptMessage(appPath));
  });
  it("rejects a shadowed Vue initialization", async () => {
    const fixture = project(
      vuePath,
      pluginImport +
        "\n" +
        appImport +
        "const app=createApp(Site); app.use(openCookiePlugin); app.mount(el); function done(initializeOpenCookie){initializeOpenCookie()}",
    );
    await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
      "Import and use initializeOpenCookie",
    );
  });

  it.each([
    [
      appPath,
      layoutRoot +
        "\n" +
        propsLayout.replace(
          "{props.children}",
          wrap("<Header title={other.children} />") + "{props.children}",
        ),
    ],
    [
      pagesPath,
      pagesRoot +
        "\n" +
        `export default function App(){ const sample=${wrap("<Page />")}; return <Other/>; }`,
    ],
    [
      reactPath,
      reactRoot +
        "\n" +
        "const example=<OpenCookieRoot><App /></OpenCookieRoot>; root.render(<App />);",
    ],
    [
      appPath,
      layoutRoot +
        "\n" +
        propsLayout +
        "\nfunction Example(){return <body><OpenCookieRoot>{children}</OpenCookieRoot></body>}",
    ],
    [
      vuePath,
      pluginImport +
        "\n" +
        readyApp.replace(
          "app.mount",
          "other.use(openCookiePlugin) || initializeOpenCookie() || app.mount",
        ),
    ],
  ])(
    "keeps an imported reference even in a decoy in %s for %s",
    async (path, source) => {
      const fixture = project(path, source);
      await initializeProject(fixture.ports, options);
      expect(fixture.files.get(path)).toBe(source);
      expect(fixture.ports.writeLine).toHaveBeenCalledWith(keptMessage(path));
    },
  );

  it("refuses a React DOM name from another module", async () => {
    const fixture = project(
      reactPath,
      defaultDom.replace("react-dom/client", "./other"),
    );
    await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
      CliConflictError,
    );
    expect(fixture.commands).toHaveLength(0);
  });

  const probeEntry =
    'import { createRoot } from "react-dom/client";\nimport App from "./App.tsx";\ncreateRoot(document.getElementById("root")!).render(<App />);\n';
  const tag = (src: string) =>
    '<script type="module" src="' + src + '"></script>';
  const react = (extra: string, files: Record<string, string> = {}) => ({
    "package.json": manifest({
      vite: "8.0.0",
      react: "19.0.0",
      "react-dom": "19.0.0",
    }),
    "index.html":
      "<!doctype html><html><head>" +
      extra +
      '</head><body><div id="root"></div>' +
      tag("/src/main.tsx") +
      "</body></html>",
    "src/main.tsx": probeEntry,
    "src/App.tsx": "export default () => null;",
    ...files,
  });
  const svelte = {
    "package.json": manifest({
      vite: "8.0.0",
      "@sveltejs/kit": "2.0.0",
      svelte: "5.0.0",
    }),
    "src/routes/+layout.ts": "export const prerender = true;",
    "src/routes/+page.svelte": "hi",
  };
  const samples: [string, Record<string, string>][] = [
    ["plain react", react("")],
    ["external module", react(tag("https://cdn.example.com/a.js"))],
    ["protocol-relative module", react(tag("//cdn.example.com/a.js"))],
    ["public module", react(tag("/boot.js"), { "public/boot.js": "1" })],
    ["react opencookie.json", react("", { "src/opencookie.json": "{}" })],
    ["svelte +layout.ts only", svelte],
    [
      "svelte both",
      {
        ...svelte,
        "src/routes/+layout.svelte":
          "<script>let { children } = $props();</script>\n{@render children()}\n",
      },
    ],
    [
      "public subfolder",
      react(tag("/assets/boot.js?rev=2#init"), {
        "public/assets/boot.js": "1",
      }),
    ],
    [
      "virtual plugin module",
      react(tag("/@vite/client") + tag("virtual:boot")),
    ],
    [
      "custom public folder",
      react(tag("/plugins/head.js"), {
        "vite.config.mjs": 'export default { publicDir: "static" }',
        "static/plugins/head.js": "1",
      }),
    ],
    [
      "public folder from a config function",
      react(tag("/plugins/boot.js"), {
        "vite.config.ts":
          'import { defineConfig } from "vite"; export default defineConfig(() => ({ publicDir: "assets" }))',
        "assets/plugins/boot.js": "1",
      }),
    ],
  ];
  it.each(samples)(
    "wires %s without replacing existing modules",
    async (_name, files) => {
      const fixture = fixturePorts(files);
      await initializeProject(fixture.ports, options);
      const entry = files[reactPath] ? reactPath : "src/routes/+layout.svelte";
      expect(fixture.files.get(entry)).toContain("OpenCookie");
      for (const [path, content] of Object.entries(files)) {
        if (path !== entry) expect(fixture.files.get(path)).toBe(content);
      }
    },
  );

  it("wires a relative entry even when a public file shares its path", async () => {
    const fixture = project(reactPath, defaultDom, tag("./src/entry.tsx"));
    fixture.files.set("src/entry.tsx", probeEntry);
    fixture.files.set("public/src/entry.tsx", "public copy");
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get("src/entry.tsx")).toContain(reactRoot);
    expect(fixture.files.get(reactPath)).toBe(defaultDom);
    expect(fixture.files.get("public/src/entry.tsx")).toBe("public copy");
  });

  it("names both extensionless matches regardless of the configured order", async () => {
    const fixture = project(reactPath, defaultDom, tag("/src/main"));
    fixture.files.set("src/main.jsx", defaultDom);
    fixture.files.set(
      "vite.config.ts",
      'export default {resolve:{extensions:[".tsx",".jsx"]}}',
    );
    const before = new Map(fixture.files);
    const attempt = initializeProject(fixture.ports, options);
    await expect(attempt).rejects.toThrow("src/main.jsx");
    await expect(attempt).rejects.toThrow(reactPath);
    expect(fixture.files).toEqual(before);
    expect(fixture.commands).toHaveLength(0);
  });

  it("refuses a widget alongside a root rendered through a variable", async () => {
    const fixture = project(
      reactPath,
      renderImport + "const app=<App />;createRoot(el).render(app)",
      tag("/src/main.tsx") + tag("/src/widget.tsx"),
    );
    fixture.files.set(
      "src/widget.tsx",
      renderImport + "createRoot(el).render(<Widget />)",
    );
    const before = new Map(fixture.files);
    await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
      "Choose one application entry",
    );
    expect(fixture.files).toEqual(before);
    expect(fixture.commands).toHaveLength(0);
  });

  it("names a missing deployment-prefixed script even with a starter", async () => {
    const src = "/shop/src/entry.tsx";
    const fixture = project(reactPath, defaultDom, tag(src));
    fixture.files.set("vite.config.ts", 'export default {base:"/shop/"}');
    fixture.files.set("src/entry.tsx", probeEntry);
    const before = new Map(fixture.files);
    await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
      tag(src),
    );
    expect(fixture.files).toEqual(before);
    expect(fixture.commands).toHaveLength(0);
  });

  it.each(["/src/missing.tsx", "/src/entry", "/../outside.tsx"])(
    "stops at a missing or inaccessible module script %s",
    async (src) => {
      const fixture = project(
        reactPath,
        defaultDom,
        `<script type="module" src="${src}"></script>`,
      );
      const before = new Map(fixture.files);
      await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
        src,
      );
      expect(fixture.files).toEqual(before);
      expect(fixture.commands).toHaveLength(0);
    },
  );

  it("keeps two real application entries ambiguous", async () => {
    const fixture = fixturePorts(
      react(tag("/src/second.tsx"), { "src/second.tsx": probeEntry }),
    );
    const before = new Map(fixture.files);
    await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
      "Choose one application entry",
    );
    expect(fixture.files).toEqual(before);
  });

  it.each([
    ["/src/main.jsx", "src/main.tsx"],
    ["/src/app.mjs", "src/app.mts"],
  ])("resolves %s to %s", async (src, path) => {
    const fixture = project(reactPath, defaultDom, tag(src));
    fixture.files.delete(reactPath);
    fixture.files.set(path, "createRoot(element).render(app);");
    await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
      path,
    );
    if (path !== reactPath) return;
    fixture.files.set(path, defaultDom);
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get(path)).toContain(reactRoot);
  });

  it("resolves a JavaScript URL to a TypeScript entry before the starter", async () => {
    const fixture = project(reactPath, defaultDom, tag("/src/entry.js"));
    fixture.files.set("src/entry.tsx", defaultDom);
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get("src/entry.tsx")).toContain(reactRoot);
    expect(fixture.files.get(reactPath)).toBe(defaultDom);
  });

  it("skips a missing local script when another names the entry", async () => {
    const fixture = project(
      reactPath,
      defaultDom,
      tag("/missing.js") + tag("/src/store"),
    );
    fixture.files.set("src/store.tsx", probeEntry);
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get(reactPath)).toBe(defaultDom);
    expect(fixture.files.get("src/store.tsx")).toContain(reactRoot);
  });

  it("counts two URLs for the same project file once", async () => {
    const fixture = project(
      reactPath,
      defaultDom,
      tag("/src/main.tsx") + tag("./src/main?rev=2"),
    );
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get(reactPath)).toContain(reactRoot);
  });

  it("keeps starter discovery for a page with only external modules", async () => {
    const fixture = project(
      reactPath,
      defaultDom,
      tag("https://cdn.example.test/plugin.js") +
        tag("//cdn.example.test/vendor.js"),
    );
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get(reactPath)).toContain(reactRoot);
  });

  it("uses the exact file ahead of extension candidates", async () => {
    const fixture = project(reactPath, defaultDom, tag("/src/entry"));
    fixture.files.set("src/entry", probeEntry);
    fixture.files.set("src/entry.tsx", defaultDom);
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get("src/entry")).toContain(reactRoot);
    expect(fixture.files.get("src/entry.tsx")).toBe(defaultDom);
  });

  const siblingCases: [string, string][] = [];
  function shadows(name: string, stem: string, extensions: string[]) {
    for (const extension of extensions)
      siblingCases.push([name, stem + "." + extension]);
  }
  for (const name of ["React with Vite", "Vue with Vite"])
    shadows(name, "src/opencookie", ["js"]);
  for (const name of [
    "React with Vite",
    "Vue with Vite",
    "SvelteKit",
    "Astro",
    "Nuxt 3",
  ]) {
    shadows(name, "opencookie.config", ["js"]);
    shadows(name, "opencookie.policy", ["js"]);
  }
  shadows("Astro", "src/opencookie.start", ["mjs", "js", "mts"]);
  shadows("Astro", "src/opencookie.styles", ["js"]);
  shadows("Nuxt 3", "opencookie-store", ["mjs", "js", "cjs", "mts"]);
  for (const name of ["Next.js App Router", "Next.js Pages Router"]) {
    shadows(name, "opencookie.policy", ["tsx"]);
    shadows(name, "opencookie.config", ["tsx"]);
  }
  it.each(siblingCases)(
    "rejects an earlier resolution in %s at %s before writing",
    async (name, path) => {
      const sample = wiringCases.find((c) => c.name === name);
      const fixture = fixturePorts({ ...sample?.files, [path]: "existing" });
      const before = new Map(fixture.files);
      await expect(initializeProject(fixture.ports, options)).rejects.toThrow(
        path,
      );
      expect(fixture.files).toEqual(before);
      expect(fixture.commands).toHaveLength(0);
    },
  );

  it.each([
    [
      "React with Vite",
      [
        "src/opencookie.mjs",
        "src/opencookie.jsx",
        "src/opencookie.json",
        "src/opencookie.astro",
        "opencookie.config.mjs",
        "opencookie.policy.mts",
      ],
    ],
    [
      "Vue with Vite",
      ["src/opencookie.vue", "src/opencookie.tsx", "src/opencookie.cts"],
    ],
    [
      "Next.js App Router",
      [
        "app/opencookie-provider.js",
        "app/opencookie-provider.ts",
        "opencookie.config.js",
        "opencookie.policy.mjs",
      ],
    ],
    [
      "Next.js Pages Router",
      [
        "opencookie-provider.ts",
        "opencookie-provider.jsx",
        "opencookie.config.jsx",
        "opencookie.policy.js",
      ],
    ],
    [
      "Nuxt 3",
      [
        "opencookie-store.tsx",
        "opencookie-store.cts",
        "opencookie-store.vue",
        "opencookie-store.json",
      ],
    ],
    [
      "SvelteKit",
      [
        "src/lib/OpenCookieProvider.ts",
        "src/routes/+layout.js",
        "opencookie.config.svelte",
      ],
    ],
    [
      "Astro",
      [
        "src/opencookie.styles.mjs",
        "src/opencookie.client.js",
        "src/opencookie.start.tsx",
        "src/opencookie.start.vue",
      ],
    ],
  ] as const)("allows harmless siblings for %s", async (name, paths) => {
    const sample = wiringCases.find((c) => c.name === name);
    const fixture = fixturePorts(sample?.files ?? {});
    for (const path of paths) fixture.files.set(path, "existing");
    await expect(
      initializeProject(fixture.ports, options),
    ).resolves.toMatchObject({ status: "initialized" });
    for (const path of paths) expect(fixture.files.get(path)).toBe("existing");
  });

  it.each([
    ["src/index.tsx", moduleScript],
    [
      "src/index.tsx",
      '<script src="./src/index.tsx?v=3" type=module></script>',
    ],
    ["src/index.tsx", moduleScript.replace("index.tsx", "index")],
  ])("chooses %s from %s", async (entry, html) => {
    const source = `${renderImport}createRoot(el).render(<App />)`;
    const fixture = project(reactPath, source, html);
    fixture.files.set("src/index.tsx", source);
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get(entry)).toContain(wrap("\n    <App />\n  "));
    expect(fixture.files.get("index.html")).toBe(html);
  });

  it("uses the entry in index.html without a manual import after a missing-file hint", async () => {
    const fixture = project("src/index.tsx", defaultDom);
    const attempt = initializeProject(fixture.ports, options);
    await expect(attempt).rejects.toThrow("index.html");
    await expect(attempt).rejects.toThrow("src/main.tsx");
    expect(fixture.commands).toHaveLength(0);
    fixture.files.set("index.html", moduleScript);
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get("src/index.tsx")).toContain(reactRoot);
    expect(fixture.files.has("src/opencookie.tsx")).toBe(true);
    expect(fixture.files.has("src/main.tsx")).toBe(false);
  });

  it("follows a Vue module script ahead of the starter, even with more than one fallback file", async () => {
    const path = "src/site.js";
    const source = appImport + "createApp(Site).mount(el)";
    const fixture = project(
      vuePath,
      source,
      '<!-- <script type=module src="/src/main.ts"></script> --><script type=module src="/src/site.js"></script>',
    );
    fixture.files.set("src/main.js", source);
    fixture.files.set(path, source);
    await initializeProject(fixture.ports, options);
    expect(fixture.files.get(path)).toContain(pluginImport);
    expect(fixture.files.get(vuePath)).toBe(source);
    expect(fixture.files.get("src/main.js")).toBe(source);
  });

  it("points a nested Vue entry at src without editing a different app", async () => {
    const path = "src/site/start.ts";
    const fixture = project(
      path,
      `${appImport}createApp(Site).mount(el)`,
      '<script type="module" src="/src/site/start.ts"></script>',
    );
    fixture.files.set(vuePath, `${appImport}createApp(Other).mount(el)`);
    const snapshot = new Map(fixture.files);
    const attempt = initializeProject(fixture.ports, options);
    await expect(attempt).rejects.toThrow(path);
    await expect(attempt).rejects.toThrow("src/");
    expect(fixture.files).toEqual(snapshot);
    expect(fixture.commands).toHaveLength(0);
  });
});

describe("autonomous framework wiring", () => {
  /** The checksum npm and jsDelivr give for the 0.1.0 loader. */
  const LOADER_0_1_0 =
    "sha384-uRQ40i7Slw9+H0ObFJMG9Zlxum1EUNq5mnzxKr0vBEwgW8/OM9oVT/q1tO6PwUXo";
  const OTHER_CHECKSUM = `sha384-${"a".repeat(64)}`;

  /** A plain HTML site as the release with this version and checksum wired it. */
  async function plainHtmlWiredBy(version: string, integrity: string) {
    const fixture = fixturePorts({
      "index.html": "<!doctype html>\n<body>\n<h1>Shop</h1>\n</body>\n",
    });
    await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
      template: "default",
    });
    for (const path of ["index.html", ".opencookie/snippet.html"]) {
      const earlier = (fixture.files.get(path) ?? "")
        .replace(/vanilla@[\d.]+/u, `vanilla@${version}`)
        .replace(/sha384-[A-Za-z\d+/]{64}/u, integrity);
      expect(earlier).toContain(`vanilla@${version}/dist/auto.iife.js`);
      fixture.files.set(path, earlier);
    }
    return fixture;
  }

  it("leaves a plain HTML page wired by an earlier release unchanged", async () => {
    const fixture = await plainHtmlWiredBy("0.1.0", LOADER_0_1_0);
    const before = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toEqual({ framework: "plain-html", status: "unchanged" });
    expect(fixture.files).toEqual(before);
  });

  it.each(["", "text/javascript", " Application/JavaScript "])(
    "accepts a plain HTML loader the browser runs as type %j",
    async (type) => {
      const fixture = await plainHtmlWiredBy("0.1.0", LOADER_0_1_0);
      const page = (fixture.files.get("index.html") ?? "").replace(
        "<script defer",
        `<script type="${type}" defer`,
      );
      fixture.files.set("index.html", page);
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).resolves.toEqual({ framework: "plain-html", status: "unchanged" });
      expect(fixture.files.get("index.html")).toBe(page);
    },
  );

  it.each([
    ["an incomplete checksum", LOADER_0_1_0, LOADER_0_1_0.slice(0, -1)],
    ["another host", "cdn.jsdelivr.net", "cdn.example.test"],
    ["another file", "auto.iife.js", "index.js"],
    ["no fixed version", "vanilla@0.1.0", "vanilla@latest"],
    ["no storage key", ' data-oc-storage-key="opencookie.consent"', ""],
    ["an empty purpose", 'purpose-id="analytics"', 'purpose-id=""'],
    ["no crossorigin", ' crossorigin="anonymous"', ""],
    [
      "a type no browser runs",
      "<script defer",
      '<script type="text/plain" defer',
    ],
    ["a module type", "<script defer", '<script type="module" defer'],
    [
      "the loader outside its markers",
      /(<!-- opencookie:init:script -->\n)(<script defer.*<\/script>\n)/u,
      "$2$1",
    ],
    [
      "a second loader",
      /(<script defer.*<\/script>\n)([^]*init:script -->\n)/u,
      "$1$2$1",
    ],
    [
      "a second loader nested between its markers",
      /(<script defer.*<\/script>\n)/u,
      "$1<div>$1</div>",
    ],
    [
      "a second loader of another script type",
      /<script defer(.*<\/script>\n)([^]*init:script -->\n)/u,
      '<script defer$1$2<script type="application/javascript" defer$1',
    ],
  ])(
    "refuses an earlier plain HTML page with %s",
    async (_, original, changed) => {
      const fixture = await plainHtmlWiredBy("0.1.0", LOADER_0_1_0);
      const page = fixture.files.get("index.html") ?? "";
      const edited = page.replace(original, changed);
      expect(edited).not.toBe(page);
      fixture.files.set("index.html", edited);
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).rejects.toMatchObject({ paths: ["index.html"] });
      expect(fixture.files.get("index.html")).toBe(edited);
    },
  );

  it("refuses an earlier loader whose checksum is not the published one, and names that one", async () => {
    const fixture = await plainHtmlWiredBy("0.1.0", OTHER_CHECKSUM);
    const before = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toMatchObject({
      hint: expect.stringMatching(
        new RegExp(
          `vanilla@0\\.1\\.0.*${LOADER_0_1_0.replaceAll("+", "\\+")}`,
          "u",
        ),
      ) as string,
      paths: ["index.html"],
    });
    expect(fixture.files).toEqual(before);
  });

  it.each([
    ["shortened", (checksum: string) => checksum.slice(0, -1)],
    ["emptied", () => ""],
  ])(
    "names the right checksum when an earlier loader's was %s",
    async (_, change) => {
      const fixture = await plainHtmlWiredBy("0.1.0", LOADER_0_1_0);
      const page = fixture.files.get("index.html") ?? "";
      const edited = page.replace(LOADER_0_1_0, change(LOADER_0_1_0));
      fixture.files.set("index.html", edited);
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).rejects.toMatchObject({
        hint: expect.stringContaining(LOADER_0_1_0) as string,
        paths: ["index.html"],
      });
      expect(fixture.files.get("index.html")).toBe(edited);
    },
  );

  it("refuses a malformed checksum on a release it does not know", async () => {
    const fixture = await plainHtmlWiredBy("99.0.0", OTHER_CHECKSUM);
    const page = fixture.files.get("index.html") ?? "";
    fixture.files.set("index.html", page.replace(OTHER_CHECKSUM, "sha384-a"));
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toMatchObject({ paths: ["index.html"] });
  });

  it("compares only the loader it set up, not a script elsewhere on the page", async () => {
    const fixture = await plainHtmlWiredBy("0.1.0", LOADER_0_1_0);
    const page = fixture.files.get("index.html") ?? "";
    const [loader = ""] = /<script defer.*<\/script>/u.exec(page) ?? [];
    const inert = loader.replace(LOADER_0_1_0, OTHER_CHECKSUM);
    fixture.files.set(
      "index.html",
      page.replace("<h1>Shop</h1>", `<h1>Shop</h1>\n<svg>${inert}</svg>`),
    );
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toEqual({ framework: "plain-html", status: "unchanged" });
  });

  it.each([
    ["with a malformed checksum", "sha384-a"],
    ["with another checksum", OTHER_CHECKSUM],
  ])(
    "leaves a page unchanged that has a second script %s outside the markers",
    async (_, checksum) => {
      const fixture = await plainHtmlWiredBy("0.1.0", LOADER_0_1_0);
      const page = fixture.files.get("index.html") ?? "";
      const [loader = ""] = /<script defer.*<\/script>/u.exec(page) ?? [];
      const other = loader.replace(LOADER_0_1_0, checksum);
      fixture.files.set(
        "index.html",
        page.replace("<h1>Shop</h1>", `<h1>Shop</h1>\n${other}`),
      );
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).resolves.toEqual({ framework: "plain-html", status: "unchanged" });
    },
  );

  it("compares the loader between its markers when a right one stands outside", async () => {
    const fixture = await plainHtmlWiredBy("0.1.0", LOADER_0_1_0);
    const page = fixture.files.get("index.html") ?? "";
    const [loader = ""] = /<script defer.*<\/script>/u.exec(page) ?? [];
    const edited = page
      .replace(
        loader,
        `<div>${loader.replace(LOADER_0_1_0, OTHER_CHECKSUM)}</div>`,
      )
      .replace("<h1>Shop</h1>", `<h1>Shop</h1>\n${loader}`);
    fixture.files.set("index.html", edited);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toMatchObject({
      hint: expect.stringContaining(LOADER_0_1_0) as string,
      paths: ["index.html"],
    });
  });

  it("goes by the published checksum when the build of the same version differs", async () => {
    const fixture = fixturePorts({
      "index.html": "<!doctype html>\n<body>\n<h1>Shop</h1>\n</body>\n",
    });
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    const page = fixture.files.get("index.html") ?? "";
    const [, version = ""] = /vanilla@([\d.]+)/u.exec(page) ?? [];
    const [built = ""] = /sha384-[A-Za-z\d+/]{64}/u.exec(page) ?? [];
    const published = Object.getOwnPropertyDescriptor(
      PUBLISHED_LOADERS,
      version,
    );
    Object.assign(PUBLISHED_LOADERS, { [version]: OTHER_CHECKSUM });
    try {
      const run = () =>
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
      const unchanged = { framework: "plain-html", status: "unchanged" };
      // A second run accepts what this build wrote.
      await expect(run()).resolves.toEqual(unchanged);
      fixture.files.set("index.html", page.replace(built, OTHER_CHECKSUM));
      await expect(run()).resolves.toEqual(unchanged);
      fixture.files.set("index.html", page.replace(built, LOADER_0_1_0));
      await expect(run()).rejects.toMatchObject({
        hint: expect.stringContaining(OTHER_CHECKSUM) as string,
      });
    } finally {
      Reflect.deleteProperty(PUBLISHED_LOADERS, version);
      if (published)
        Object.defineProperty(PUBLISHED_LOADERS, version, published);
    }
  });

  it("names this build's checksum when its loader was changed and the version is not published yet", async () => {
    const fixture = fixturePorts({
      "index.html": "<!doctype html>\n<body>\n<h1>Shop</h1>\n</body>\n",
    });
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    const page = fixture.files.get("index.html") ?? "";
    const [, version = ""] = /vanilla@([\d.]+)/u.exec(page) ?? [];
    const [checksum = ""] = /sha384-[A-Za-z\d+/]{64}/u.exec(page) ?? [];
    const published = Object.getOwnPropertyDescriptor(
      PUBLISHED_LOADERS,
      version,
    );
    Reflect.deleteProperty(PUBLISHED_LOADERS, version);
    try {
      fixture.files.set("index.html", page.replace(checksum, OTHER_CHECKSUM));
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).rejects.toMatchObject({
        hint: expect.stringContaining(checksum) as string,
        paths: ["index.html"],
      });
    } finally {
      if (published)
        Object.defineProperty(PUBLISHED_LOADERS, version, published);
    }
  });

  it("leaves the loader of a release it does not know unchanged", async () => {
    const fixture = await plainHtmlWiredBy("99.0.0", OTHER_CHECKSUM);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toEqual({ framework: "plain-html", status: "unchanged" });
  });

  const OWN_LOADER = `<script defer src="https://cdn.jsdelivr.net/npm/@opencookie-dev/vanilla@0.7.0/dist/auto.iife.js" crossorigin="anonymous" data-oc-policy-version="1" data-oc-storage-key="shop" data-oc-purpose-id="analytics"></script>`;

  it.each([
    ["in the body", `<body>\n${OWN_LOADER}\n</body>`],
    ["in the head", `<head>${OWN_LOADER}</head>\n<body></body>`],
    [
      "from the site itself",
      `<body>\n${OWN_LOADER.replace(/https:.*dist/u, "/js")}\n</body>`,
    ],
    [
      "with a query",
      `<body>\n${OWN_LOADER.replace("iife.js", "iife.js?v=2")}\n</body>`,
    ],
  ])(
    "adds no second loader to a page that has its own %s",
    async (_, markup) => {
      const page = `<!doctype html>\n${markup}\n`;
      const fixture = fixturePorts({ "index.html": page });
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).rejects.toMatchObject({
        hint: expect.stringContaining(
          "already has an OpenCookie script",
        ) as string,
        paths: ["index.html"],
      });
      expect(Object.fromEntries(fixture.files)).toEqual({ "index.html": page });
    },
  );

  it.each([
    ["in a comment", `<!-- ${OWN_LOADER} -->`],
    [
      "of the same file name without settings",
      '<script src="/js/auto.iife.js"></script>',
    ],
    [
      "with settings but another file",
      OWN_LOADER.replace("auto.iife.js", "index.js"),
    ],
  ])("sets up a page with a script %s", async (_, markup) => {
    const fixture = fixturePorts({
      "index.html": `<!doctype html>\n<body>\n${markup}\n</body>\n`,
    });
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    expect(fixture.files.get("index.html")).toContain(
      "<!-- opencookie:init:script -->",
    );
  });

  it("leaves a SvelteKit layout wired by an earlier release unchanged", async () => {
    const layout = `<!-- opencookie:init:generated -->\n<script lang="ts">\n  // opencookie:init:import\n  import OpenCookieProvider from "$lib/OpenCookieProvider.svelte";\n  // /opencookie:init:import\n  let { children } = $props();\n</script>\n\n<OpenCookieProvider>\n  {@render children()}\n</OpenCookieProvider>\n<!-- /opencookie:init:generated -->\n`;
    const fixture = fixturePorts({
      "package.json": manifest({ "@sveltejs/kit": "latest" }),
      "pnpm-lock.yaml": "",
      "src/routes/+layout.svelte": layout,
      "svelte.config.js": "export default {};\n",
    });
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    expect(fixture.files.get("src/routes/+layout.svelte")).toBe(layout);
  });

  it("leaves a SvelteKit layout edited by an earlier release unchanged", async () => {
    const layout = `<script lang="ts">\n  // opencookie:init:import\n  import OpenCookieProvider from "$lib/OpenCookieProvider.svelte";\n  // /opencookie:init:import\n  let { children } = $props();\n</script>\n\n<!-- opencookie:init:provider -->\n<OpenCookieProvider>\n  {@render children()}\n</OpenCookieProvider>\n<!-- /opencookie:init:provider -->\n`;
    const fixture = fixturePorts({
      "package.json": manifest({ "@sveltejs/kit": "latest" }),
      "pnpm-lock.yaml": "",
      "src/routes/+layout.svelte": layout,
      "svelte.config.js": "export default {};\n",
    });
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    expect(fixture.files.get("src/routes/+layout.svelte")).toBe(layout);
  });

  it("leaves an earlier-release SvelteKit layout with a reindented import unchanged", async () => {
    const layout = `<script lang="ts">\n  // opencookie:init:import\n\timport OpenCookieProvider from "$lib/OpenCookieProvider.svelte";\n  // /opencookie:init:import\n  let { children } = $props();\n</script>\n\n<!-- opencookie:init:provider -->\n<OpenCookieProvider>\n  {@render children()}\n</OpenCookieProvider>\n<!-- /opencookie:init:provider -->\n`;
    const fixture = fixturePorts({
      "package.json": manifest({ "@sveltejs/kit": "latest" }),
      "pnpm-lock.yaml": "",
      "src/routes/+layout.svelte": layout,
      "svelte.config.js": "export default {};\n",
    });
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toBeDefined();
    expect(fixture.files.get("src/routes/+layout.svelte")).toBe(layout);
  });

  const shopResource =
    '<script type="text/plain" data-src="/shop.js" data-oc-resource="shop" data-oc-category="statistics"></script>';

  it("leaves a plain HTML page with its own settings and resources unchanged", async () => {
    const fixture = await plainHtmlWiredBy("0.1.0", LOADER_0_1_0);
    const page = (fixture.files.get("index.html") ?? "")
      .replace('"policy-1"', '"shop-2"')
      .replace('"opencookie.consent"', '"shop.consent"')
      .replace('purpose-id="analytics"', 'purpose-id="statistics"')
      .replace("Understand aggregate site usage.", "Count visits.")
      .replace(/<script type="text\/plain".*<\/script>/u, shopResource);
    expect(page).toContain(shopResource);
    expect(page).toContain('data-oc-policy-version="shop-2"');
    fixture.files.set("index.html", page);
    const before = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toEqual({ framework: "plain-html", status: "unchanged" });
    expect(fixture.files).toEqual(before);
  });

  it("refuses this release's plain HTML loader with another checksum", async () => {
    const fixture = fixturePorts({
      "index.html": "<!doctype html>\n<body></body>\n",
    });
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    fixture.files.set(
      "index.html",
      (fixture.files.get("index.html") ?? "").replace(
        /sha384-[A-Za-z\d+/]{64}/u,
        `sha384-${"a".repeat(64)}`,
      ),
    );
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toMatchObject({ paths: ["index.html"] });
  });

  it("keeps a SvelteKit layout's own $lib imports and wires it once", async () => {
    const fixture = fixturePorts({
      "package.json": manifest({ "@sveltejs/kit": "latest" }),
      "pnpm-lock.yaml": "",
      "src/routes/+layout.svelte": `<script lang="ts">\n  import Header from "$lib/Header.svelte";\n  let { children } = $props();\n</script>\n\n<Header />\n{@render children()}\n`,
      "svelte.config.js": "export default {};\n",
    });
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    expect(fixture.files.get("src/routes/+layout.svelte")).toBe(
      `<script lang="ts">\n  // opencookie:init:import\n  import OpenCookieProvider from "../lib/OpenCookieProvider.svelte";\n  // /opencookie:init:import\n  import Header from "$lib/Header.svelte";\n  let { children } = $props();\n</script>\n\n<Header />\n<!-- opencookie:init:provider -->\n<OpenCookieProvider>\n  {@render children()}\n</OpenCookieProvider>\n<!-- /opencookie:init:provider -->\n`,
    );
    const snapshot = new Map(fixture.files);
    const second = await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });
    expect(second.status).toBe("unchanged");
    expect(fixture.files).toEqual(snapshot);
  });

  it.each(wiringCases)(
    "wires $name and is byte-stable on a second run",
    async ({ entryPath, expected, files: initial }) => {
      const fixture = fixturePorts(initial);
      const first = await initializeProject(fixture.ports, {
        projectRoot: "/app",
        yes: true,
      });
      expect(first.status).toBe("initialized");
      const wired = fixture.files.get(entryPath) ?? "";
      expect(wired).toContain("opencookie:init");
      for (const fragment of expected) expect(wired).toContain(fragment);
      if (entryPath !== "index.html") {
        expect(fixture.commands[0]?.args).toContain("@opencookie-dev/vanilla");
      }

      const snapshot = new Map(fixture.files);
      const second = await initializeProject(fixture.ports, {
        projectRoot: "/app",
        yes: true,
      });
      expect(second.status).toBe("unchanged");
      expect(fixture.files).toEqual(snapshot);
      expect(fixture.commands).toHaveLength(entryPath === "index.html" ? 0 : 1);
    },
  );

  it.each([
    {
      entryPath: "src/main.tsx",
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";

createRoot(document.getElementById("root")!).render(<App />);
`,
      },
      mutate: (content: string) =>
        content.replace('from "react-dom/client"', 'from "./decoy-renderer"'),
      name: "React createRoot ownership",
      handEdit: true,
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
}
`,
        "app/page.tsx": "export default function Page() { return null; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      mutate: (content: string) =>
        content.replace(
          "export default function RootLayout({ children }: { children: ReactNode }) {\n",
          "export default function RootLayout({ children }: { children: ReactNode }) {\n  const OpenCookieRoot = ({ children }: { children: ReactNode }) => <>{children}</>;\n",
        ),
      name: "Next App local provider shadow",
    },
    {
      entryPath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `import type { AppProps } from "next/app";

export default function App({ Component, pageProps }: AppProps) {
  return <Component {...pageProps} />;
}
`,
        "pnpm-lock.yaml": "",
      },
      mutate: (content: string) =>
        content.replace(
          "export default function App({ Component, pageProps }: AppProps) {\n",
          "export default function App({ Component, pageProps }: AppProps) {\n  const OpenCookieRoot = Component;\n",
        ),
      name: "Next Pages local provider shadow",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      mutate: (content: string) =>
        content.replace(
          /<!-- opencookie:init:provider -->[\s\S]*?<!-- \/opencookie:init:provider -->/u,
          "{#each [null] as OpenCookieProvider}\n$&\n{/each}",
        ),
      name: "Svelte template provider shadow",
    },
    {
      entryPath: "src/main.tsx",
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";
createRoot(document.getElementById("root")!).render(<App />);
`,
      },
      mutate: (content: string) =>
        content.replace(
          "import { OpenCookieRoot }",
          "import type { OpenCookieRoot }",
        ),
      name: "React type-only provider import",
    },
    {
      entryPath: "src/main.tsx",
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";
createRoot(document.getElementById("root")!).render(<App />);
`,
      },
      mutate: (content: string) =>
        content.replace(
          "import { OpenCookieRoot }",
          "import { type OpenCookieRoot }",
        ),
      name: "React type-only provider specifier",
    },
    {
      entryPath: "src/main.ts",
      files: {
        "package.json": manifest({ vite: "latest", vue: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";
createApp(App).mount("#app");
`,
      },
      mutate: (content: string) =>
        content.replace(
          "import { initializeOpenCookie, openCookiePlugin }",
          "import type { initializeOpenCookie, openCookiePlugin }",
        ),
      name: "Vue type-only integration import",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
}
`,
        "app/page.tsx": "export default function Page() { return null; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      mutate: (content: string) =>
        content.replace(
          "import { OpenCookieRoot }",
          "import type { OpenCookieRoot }",
        ),
      name: "Next App type-only provider import",
    },
    {
      entryPath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `export default function App({ Component, pageProps }) {
  return <Component {...pageProps} />;
}
`,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
      },
      mutate: (content: string) =>
        content.replace(
          "import { OpenCookieRoot }",
          "import type { OpenCookieRoot }",
        ),
      name: "Next Pages type-only provider import",
    },
    {
      entryPath: "astro.config.mjs",
      files: {
        "astro.config.mjs": `import { defineConfig } from "astro/config";
export default defineConfig({});
`,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      mutate: (content: string) =>
        content.replace(
          "import openCookie from",
          "import type openCookie from",
        ),
      name: "Astro type-only integration import",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      mutate: (content: string) =>
        content.replace(
          "import OpenCookieProvider from",
          "import type OpenCookieProvider from",
        ),
      name: "Svelte type-only provider import",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      mutate: (content: string) =>
        content
          .replaceAll("<OpenCookieProvider>", "<opencookieprovider>")
          .replaceAll("</OpenCookieProvider>", "</opencookieprovider>"),
      name: "Svelte lowercase custom-element provider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      mutate: (content: string) =>
        content
          .replace(
            "<!-- opencookie:init:provider -->",
            "<!-- opencookie:init:provider -->\n{#if false}",
          )
          .replace(
            "<!-- /opencookie:init:provider -->",
            "{/if}\n<!-- /opencookie:init:provider -->",
          ),
      name: "Svelte provider hidden by an outer block",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      mutate: (content: string) =>
        content.replace(
          "  {@render children()}",
          "  {#if false}{@render children()}{/if}",
        ),
      name: "Svelte render hidden inside the provider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      mutate: (content: string) => `${content}{@render children()}\n`,
      name: "Svelte second render outside the provider",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
}
`,
        "app/page.tsx": "export default function Page() { return null; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      mutate: (content: string) =>
        content
          .replace(
            "export default function RootLayout",
            "export default (function OpenCookieRoot",
          )
          .replace(/\n\}\n$/u, "\n});\n"),
      name: "Next App managed function self-binding",
    },
    {
      entryPath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `export default function App({ Component, pageProps }) {
  return <Component {...pageProps} />;
}
`,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
      },
      mutate: (content: string) =>
        content
          .replace(
            "export default function App",
            "export default (function OpenCookieRoot",
          )
          .replace(/\n\}\n$/u, "\n});\n"),
      name: "Next Pages managed function self-binding",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      mutate: (content: string) =>
        content.replace(
          '<script lang="ts">',
          '<script module lang="ts">\n  const OpenCookieProvider = "consumer-owned";\n</script>\n<script lang="ts">',
        ),
      name: "Svelte managed module provider binding",
    },
  ])(
    "checks $name introduced after the first managed run",
    async ({ entryPath, files, mutate, handEdit }) => {
      const fixture = fixturePorts(files);
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).resolves.toMatchObject({ status: "initialized" });
      const wired = fixture.files.get(entryPath) ?? "";
      const shadowed = mutate(wired);
      expect(shadowed).not.toBe(wired);
      fixture.files.set(entryPath, shadowed);
      const before = new Map(fixture.files);
      const commandCount = fixture.commands.length;

      if (handEdit) {
        await initializeProject(fixture.ports, {
          projectRoot: "/app",
          yes: true,
        });
        expect(fixture.ports.writeLine).toHaveBeenCalledWith(
          keptMessage(entryPath),
        );
      } else
        await expect(
          initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
        ).rejects.toThrow(CliConflictError);
      expect(fixture.files).toEqual(before);
      expect(fixture.commands).toHaveLength(commandCount);
    },
  );

  it("refuses an unsupported custom entrypoint without changing any file", async () => {
    const fixture = fixturePorts({
      "package.json": manifest({ react: "latest", vite: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.tsx": "bootstrapApplicationThroughCustomRenderer();\n",
    });
    const before = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);
    expect(fixture.files).toEqual(before);
    expect(fixture.commands).toHaveLength(0);
  });

  it.each([
    {
      entryPath: "src/main.ts",
      files: {
        "package.json": manifest({ vite: "latest", vue: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";
function exampleMount() {
  createApp(App).mount("#app");
}
const app = createApp(App);
app.mount("#app");
void exampleMount;
`,
      },
      name: "an executable Vue helper decoy",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";
function Example({ children }: { children: ReactNode }) {
  return <body>{children}</body>;
}
export default function RootLayout(props: { children: ReactNode }) {
  return <html><body>{other.children}</body></html>;
}
void Example;
`,
        "app/page.tsx":
          "export default function Page() { return <main>Home</main>; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "an executable Next layout helper decoy",
    },
    {
      entryPath: "nuxt.config.ts",
      files: {
        "nuxt.config.ts": `const customConfig = {};
const example = "defineNuxtConfig({";
export default defineNuxtConfig(customConfig);
void example;
`,
        "package.json": manifest({ nuxt: "4.5.2" }),
        "pnpm-lock.yaml": "",
      },
      name: "a Nuxt string decoy beside a custom config",
    },
    {
      entryPath: "astro.config.mjs",
      files: {
        "astro.config.mjs": `import { defineConfig } from "astro/config";
const customConfig = {};
const example = "defineConfig({";
export default defineConfig(customConfig);
void example;
`,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "an Astro string decoy beside a custom config",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";

export default function RootLayout(props: { children: ReactNode }) {
  const {children} = props;
  return <html><body>{other.children}</body></html>;
}
`,
        "app/page.tsx":
          "export default function Page() { return <main>Home</main>; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "a custom Next App layout",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";

const example = "<body>{children}</body>";

export default function RootLayout(props: { children: ReactNode }) {
  return <html><body>{other.children}</body></html>;
}

void example;
`,
        "app/page.tsx":
          "export default function Page() { return <main>Home</main>; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "a Next string-literal body decoy",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";

const quotePattern = /"/;
const example = "<body>{children}</body>";

export default function RootLayout(props: { children: ReactNode }) {
  return <html><body>{other.children}</body></html>;
}

void quotePattern;
void example;
`,
        "app/page.tsx":
          "export default function Page() { return <main>Home</main>; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "a Next regex-before-string body decoy",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";

if (globalThis.name) /"/.test(globalThis.name);
const example = "<body>{children}</body>";

export default function RootLayout(props: { children: ReactNode }) {
  return <html><body>{other.children}</body></html>;
}

void example;
`,
        "app/page.tsx":
          "export default function Page() { return <main>Home</main>; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "a Next statement-position regex decoy",
    },
    {
      entryPath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `import type { AppProps } from "next/app";

export default function App({ Component, pageProps }: AppProps) {
  const page = <Component {...pageProps} />;
  return page;
}
`,
        "pnpm-lock.yaml": "",
      },
      name: "a custom Next Pages renderer",
    },
  ])("refuses $name before installation", async ({ entryPath, files }) => {
    const fixture = fixturePorts(files);
    const before = new Map(fixture.files);

    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);

    expect(fixture.files).toEqual(before);
    expect(fixture.files.get(entryPath)).toBe(before.get(entryPath));
    expect(fixture.commands).toHaveLength(0);
  });

  it("preserves a supported Next directive prologue before injected imports", async () => {
    const fixture = fixturePorts({
      "app/layout.tsx": `"use client";

import type { ReactNode } from "react";

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
}
`,
      "app/page.tsx":
        "export default function Page() { return <main>Home</main>; }\n",
      "package.json": manifest({ next: "latest", react: "latest" }),
      "pnpm-lock.yaml": "",
    });

    await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });

    expect(fixture.files.get("app/layout.tsx")).toMatch(
      /^"use client";\n\n\/\/ opencookie:init:import\n/u,
    );
  });

  it("preserves a Next directive prologue after a leading license comment", async () => {
    const fixture = fixturePorts({
      "app/layout.tsx": `/* Copyright Example Corp. Licensed MIT. */
"use client";

import type { ReactNode } from "react";

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
}
`,
      "app/page.tsx":
        "export default function Page() { return <main>Home</main>; }\n",
      "package.json": manifest({ next: "latest", react: "latest" }),
      "pnpm-lock.yaml": "",
    });

    await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });

    expect(fixture.files.get("app/layout.tsx")).toMatch(
      /^\/\* Copyright Example Corp\. Licensed MIT\. \*\/\n"use client";\n\n\/\/ opencookie:init:import\n/u,
    );
  });

  it.each([
    {
      name: "leading blank and line-comment trivia",
      prologue: '\n// Licensed MIT.\n"use client";\n\n',
    },
    {
      name: "a trailing directive comment",
      prologue: '"use client"; // client boundary\n\n',
    },
    {
      name: "an inter-directive block comment",
      prologue:
        '"use strict";\n/* Keep directives contiguous. */\n"use client";\n\n',
    },
  ])("preserves Next directives with $name", async ({ prologue }) => {
    const fixture = fixturePorts({
      "app/layout.tsx": `${prologue}import type { ReactNode } from "react";

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
}
`,
      "app/page.tsx":
        "export default function Page() { return <main>Home</main>; }\n",
      "package.json": manifest({ next: "latest", react: "latest" }),
      "pnpm-lock.yaml": "",
    });

    await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });

    expect(fixture.files.get("app/layout.tsx")).toMatch(
      new RegExp(
        `^${prologue.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}// opencookie:init:import\\n`,
        "u",
      ),
    );
  });

  it("refuses an incomplete initialization marker", async () => {
    const fixture = fixturePorts({
      "package.json": manifest({ react: "latest", vite: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.tsx": `// opencookie:init
import { OpenCookieRoot } from "./opencookie.js";
createRoot(root).render(<OpenCookieRoot><App /></OpenCookieRoot>);
`,
    });
    const before = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);
    expect(fixture.files).toEqual(before);
    expect(fixture.commands).toHaveLength(0);
  });

  it("rejects swapped Astro marker ownership on a managed rerun", async () => {
    const fixture = fixturePorts({
      "astro.config.mjs": `import { defineConfig } from "astro/config";
export default defineConfig({});
`,
      "package.json": manifest({ astro: "latest" }),
      "pnpm-lock.yaml": "",
    });
    await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });
    const managed = fixture.files.get("astro.config.mjs") ?? "";
    fixture.files.set(
      "astro.config.mjs",
      managed
        .replaceAll(":import", ":temporary")
        .replaceAll(":config", ":import")
        .replaceAll(":temporary", ":config"),
    );
    const before = new Map(fixture.files);

    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);
    expect(fixture.files).toEqual(before);
  });

  it("rejects a React import detached from its managed marker", async () => {
    const fixture = fixturePorts({
      "package.json": manifest({ react: "latest", vite: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";
createRoot(document.getElementById("root")).render(<App />);
`,
    });
    await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });
    const managed = fixture.files.get("src/main.tsx") ?? "";
    const importLine = 'import { OpenCookieRoot } from "./opencookie.js";';
    fixture.files.set(
      "src/main.tsx",
      managed.replace(
        `// opencookie:init:import\n${importLine}\n// /opencookie:init:import`,
        `${importLine}\n// opencookie:init:import\nconst consumerOwned = true;\n// /opencookie:init:import`,
      ),
    );
    const before = new Map(fixture.files);

    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);
    expect(fixture.files).toEqual(before);
  });

  it("rejects a React marker containing only an import comment decoy", async () => {
    const fixture = fixturePorts({
      "package.json": manifest({ react: "latest", vite: "latest" }),
      "pnpm-lock.yaml": "",
      "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";
createRoot(document.getElementById("root")).render(<App />);
`,
    });
    await initializeProject(fixture.ports, {
      projectRoot: "/app",
      yes: true,
    });
    const managed = fixture.files.get("src/main.tsx") ?? "";
    const importLine = 'import { OpenCookieRoot } from "./opencookie.js";';
    fixture.files.set(
      "src/main.tsx",
      managed.replace(
        `// opencookie:init:import\n${importLine}\n// /opencookie:init:import`,
        `${importLine}\n// opencookie:init:import\n/* ${importLine} */\n// /opencookie:init:import`,
      ),
    );
    const before = new Map(fixture.files);

    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);
    expect(fixture.files).toEqual(before);
  });

  it.each([
    {
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App";
import CustomApp from "./CustomApp";

const condition = globalThis.name.length > 0;
createRoot(document.getElementById("root")!).render(
  condition ? <App /> : <CustomApp />,
);
`,
      },
      name: "a conditional React render root",
    },
    {
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App";

createRoot(document.getElementById("root")!).render(<App />, onRendered);
`,
      },
      name: "a React render call with a second argument",
    },
    {
      files: {
        "app/layout.tsx": `export default function RootLayout(props) {
  function Example({ children }) {
    return <html><body>{children}</body></html>;
  }
  void Example;
  return <html><body>{other.children}</body></html>;
}
`,
        "app/page.tsx":
          "export default function Page() { return <main>Home</main>; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "a canonical-looking nested Next App helper",
    },
    {
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `export default function App({ Component, pageProps }) {
  function Example() {
    return <Component {...pageProps} />;
  }
  void Example;
  return renderApplication(Component, pageProps);
}
`,
        "pages/index.tsx":
          "export default function Page() { return <main>Home</main>; }\n",
        "pnpm-lock.yaml": "",
      },
      name: "a canonical-looking nested Next Pages helper",
    },
    {
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
  const example = "{@render children()}";
</script>
<CustomRenderer>{children}</CustomRenderer>
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "a Svelte render string inside script",
    },
    {
      files: {
        "index.html":
          '<!doctype html><html><head></head><script>const example = "</body>";</script></html>\n',
      },
      name: "an HTML closing-body string without a body end tag",
    },
    {
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `// opencookie:init
// /opencookie:init
const docs = 'import { OpenCookieRoot } from "./opencookie.js"; <OpenCookieRoot>';
createRoot(root).render(<App />);
void docs;
`,
      },
      name: "balanced markers disconnected from the React root",
    },
    {
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `// opencookie:init:import
import { OpenCookieRoot } from "./opencookie.js";
// /opencookie:init:import
// opencookie:init:import
// /opencookie:init:import
createRoot(root).render(<OpenCookieRoot><App /></OpenCookieRoot>);
`,
      },
      name: "duplicate named initialization markers",
    },
    {
      files: {
        "nuxt.config.ts": `export default defineNuxtConfig({
  "modules": getModules(),
});
`,
        "package.json": manifest({ nuxt: "4.5.2" }),
        "pnpm-lock.yaml": "",
      },
      name: "a quoted Nuxt modules key without a plain list",
    },
    {
      files: {
        "nuxt.config.ts": `export default defineNuxtConfig({
  [\`modules\`]: [],
});
`,
        "package.json": manifest({ nuxt: "4.5.2" }),
        "pnpm-lock.yaml": "",
      },
      name: "a computed static Nuxt modules key",
    },
    {
      files: {
        "nuxt.config.ts": `const key = "modules";
export default defineNuxtConfig({ [key]: [] });
`,
        "package.json": manifest({ nuxt: "4.5.2" }),
        "pnpm-lock.yaml": "",
      },
      name: "a dynamic Nuxt config key",
    },
    {
      files: {
        "nuxt.config.ts": `const custom = {};
export default defineNuxtConfig({ ...custom });
`,
        "package.json": manifest({ nuxt: "4.5.2" }),
        "pnpm-lock.yaml": "",
      },
      name: "a Nuxt spread that may override modules",
    },
    {
      files: {
        "astro.config.mjs": `import { defineConfig } from "astro/config";
export default defineConfig({ "integrations": getIntegrations() });
`,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "a quoted Astro integrations key without a plain list",
    },
    {
      files: {
        "astro.config.mjs": `import { defineConfig } from "astro/config";
export default defineConfig({ ["integrations"]: [] });
`,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "a computed static Astro integrations key",
    },
    {
      files: {
        "astro.config.mjs": `import { defineConfig } from "astro/config";
const custom = {};
export default defineConfig({ ...custom });
`,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "an Astro spread that may override integrations",
    },
  ])("refuses $name before any command or write", async ({ files }) => {
    const fixture = fixturePorts(files);
    const before = new Map(fixture.files);

    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);

    expect(fixture.files).toEqual(before);
    expect(fixture.commands).toHaveLength(0);
  });

  it.each([
    {
      entryPath: "src/main.tsx",
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";
interface createRoot { readonly example: true }
type App = { readonly example: true };
interface OpenCookieRoot { readonly example: true }
createRoot(document.getElementById("root")).render(<App />);
`,
      },
      expected: "<OpenCookieRoot>",
      name: "React with same-name type declarations",
    },
    {
      entryPath: "src/main.ts",
      files: {
        "package.json": manifest({ vite: "latest", vue: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";
interface createApp { readonly example: true }
type App = { readonly example: true };
interface initializeOpenCookie { readonly example: true }
type openCookiePlugin = { readonly example: true };
createApp(App).mount("#app");
`,
      },
      expected: ".use(openCookiePlugin)",
      name: "Vue with same-name type declarations",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";
interface OpenCookieRoot { readonly example: true }
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
}
`,
        "app/page.tsx": "export default function Page() { return null; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      expected: "<OpenCookieRoot>{children}</OpenCookieRoot>",
      name: "Next App with a same-name provider interface",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";
export default function RootLayout({ children }: { children: ReactNode }) {
  interface OpenCookieRoot { readonly example: true }
  return <html><body>{children}</body></html>;
}
`,
        "app/page.tsx": "export default function Page() { return null; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      expected: "<OpenCookieRoot>{children}</OpenCookieRoot>",
      name: "Next App with a function-local provider interface",
    },
    {
      entryPath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `type OpenCookieRoot = { readonly example: true };
export default function App({ Component, pageProps }) {
  return <Component {...pageProps} />;
}
`,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
      },
      expected: "<OpenCookieRoot>",
      name: "Next Pages with a same-name provider type",
    },
    {
      entryPath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `export default function App({ Component, pageProps }) {
  type OpenCookieRoot = { readonly example: true };
  return <Component {...pageProps} />;
}
`,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
      },
      expected: "<OpenCookieRoot>",
      name: "Next Pages with a function-local provider type",
    },
    {
      entryPath: "astro.config.ts",
      files: {
        "astro.config.ts": `import { defineConfig } from "astro/config";
interface defineConfig { readonly example: true }
type openCookie = { readonly example: true };
export default defineConfig({});
`,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      expected: "integrations: [openCookie(",
      name: "Astro with same-name type declarations",
    },
    {
      entryPath: "nuxt.config.ts",
      files: {
        "nuxt.config.ts": `const docs = "modules:";
// modules: is discussed in the migration guide.
export default defineNuxtConfig({ runtimeConfig: { modules: [] } });
void docs;
`,
        "package.json": manifest({ nuxt: "4.5.2" }),
        "pnpm-lock.yaml": "",
      },
      expected: 'modules: [["@opencookie-dev/nuxt"',
      name: "Nuxt config with nested and inert modules decoys",
    },
    {
      entryPath: "astro.config.mjs",
      files: {
        "astro.config.mjs": `import { defineConfig } from "astro/config";
const docs = "integrations:";
// integrations: is discussed in the migration guide.
export default defineConfig({ vite: { integrations: [] } });
void docs;
`,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      expected: "integrations: [openCookie(",
      name: "Astro config with nested and inert integrations decoys",
    },
    {
      entryPath: "index.html",
      files: {
        "index.html": `<!doctype html>
<html><head>
  <!-- </body> -->
  <script>const example = "</body>";</script>
</head><body data-example="</body>"><main>Home</main></body></html>
`,
      },
      expected: "<!-- opencookie:init:script -->",
      name: "HTML with inert closing-body decoys and one real end tag",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
  const scriptDecoy = "{@render children()}";
</script>
<style>.example::after { content: "{@render children()}"; }</style>
<!-- {@render children()} -->
<div data-example={'{@render children()}'}>{@render children()}</div>
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with script style comment and attribute decoys",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const text = "";
  let { children } = $props();
</script>
<p>{[.../}{@render children()}/.exec(text) ?? []].length}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a render decoy in a regex spread operand",
      preserved: "/}{@render children()}/.exec(text)",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const state = { return: 4 };
  let { children } = $props();
</script>
<p>{state.return / 2}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with division after a keyword property",
      preserved: "{state.return / 2}",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const of = 4;
  let { children } = $props();
</script>
<p>{of / 2}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with division after a contextual identifier",
      preserved: "{of / 2}",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const text = "";
  let { children } = $props();
</script>
<p>{(() => { if (true) /}}{@render children()}/.test(text); return 1; })()}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a render decoy after a control head",
      preserved: "/}}{@render children()}/.test(text)",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const text = "";
  let { children } = $props();
</script>
<p>{(() => { {} /}}{@render children()}/.test(text); return 1; })()}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a render decoy after a statement block",
      preserved: "/}}{@render children()}/.test(text)",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script module lang="ts">
  type OpenCookieProvider = { readonly example: true };
</script>
<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a module-only provider type",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script module lang="ts">
  const example = <number>1;
</script>
<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a module-script angle assertion",
      preserved: "const example = <number>1;",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const example = <number>1;
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with an instance-script angle assertion",
      preserved: "const example = <number>1;",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  type OpenCookieProvider = { readonly example: true };
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with an instance-script provider type",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  interface OpenCookieProvider { readonly example: true }
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with an instance-script provider interface",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  interface OpenCookieProvider { readonly example: true }
  let { children } = $props();
</script>
{#snippet row(item: OpenCookieProvider)}<span>{item}</span>{/snippet}
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a provider type in a snippet parameter",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const rows = [{ OpenCookieProvider: 1 }];
  let { children } = $props();
</script>
{#each rows as { OpenCookieProvider: item }}<span>{item}</span>{/each}
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a provider property in an each pattern",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const rows = { OpenCookieProvider: [1] };
  let { children } = $props();
</script>
{#each rows.OpenCookieProvider as item}<span>{item}</span>{/each}
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a provider property in an each iterable",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
<p>{"<div>"}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with an HTML-like string expression",
      preserved: '{"<div>"}',
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<p>{"😀<div>"}</p>
<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with an astral expression before its script",
      preserved: '{"😀<div>"}',
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
<p>{"😀<div>"}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with an astral expression after its script",
      preserved: '{"😀<div>"}',
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const text = "";
  let { children } = $props();
</script>
<p>{text.includes("<script>")}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with an HTML-like script string expression",
      preserved: '{text.includes("<script>")}',
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{#snippet row<T>(item: T)}<span>{item}</span>{/snippet}
{@html "<b>x</b>"}
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with generic snippets and raw HTML strings",
      preserved: '{@html "<b>x</b>"}',
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
<p>{(<number>1) + 1}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a TypeScript angle assertion",
      preserved: "{(<number>1) + 1}",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
<p>{(<T>(value: T) => value)(1)}</p>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a TypeScript generic arrow",
      preserved: "{(<T>(value: T) => value)(1)}",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const count = 2;
  let { children } = $props();
</script>
<div title="{count > 1 ? "many" : "one"}">{count}</div>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with a quoted attribute expression",
      preserved: 'title="{count > 1 ? "many" : "one"}"',
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<div title="{text.includes("<script>") ? "<div>" : ""}">x</div>
<script lang="ts">
  const text = "";
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      expected: "<OpenCookieProvider>",
      name: "Svelte with an HTML-like quoted attribute expression",
      preserved: 'title="{text.includes("<script>") ? "<div>" : ""}"',
    },
  ])("wires $name at the structural root", async (scenario) => {
    const { entryPath, expected, files } = scenario;
    const fixture = fixturePorts(files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toMatchObject({ status: "initialized" });
    expect(fixture.files.get(entryPath)).toContain(expected);
    if ("preserved" in scenario) {
      expect(fixture.files.get(entryPath)).toContain(scenario.preserved);
    }
    const snapshot = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toMatchObject({ status: "unchanged" });
    expect(fixture.files).toEqual(snapshot);
  });

  it("keeps a compact Svelte instance script valid and byte-stable", async () => {
    const fixture = fixturePorts({
      "package.json": manifest({ "@sveltejs/kit": "latest" }),
      "pnpm-lock.yaml": "",
      "src/routes/+layout.svelte":
        '<script lang="ts">let { children } = $props();</script>{@render children()}\n',
      "svelte.config.js": "export default {};\n",
    });

    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toMatchObject({ status: "initialized" });
    const wired = fixture.files.get("src/routes/+layout.svelte") ?? "";
    expect(wired).toContain(
      "// /opencookie:init:import\nlet { children } = $props();",
    );
    const snapshot = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toMatchObject({ status: "unchanged" });
    expect(fixture.files).toEqual(snapshot);
  });

  it("ignores nested Svelte JSON-LD and raw script payloads", async () => {
    const fixture = fixturePorts({
      "package.json": manifest({ "@sveltejs/kit": "latest" }),
      "pnpm-lock.yaml": "",
      "src/routes/+layout.svelte": `<script context="module" lang="ts">
  const schemaEnabled = true;
</script>
<script lang="ts">
  let { children } = $props();
</script>
<svelte:head>
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite"}</script>
  <script type="text/plain">not valid JavaScript = ; // opencookie:init:raw</script>
</svelte:head>
{@render children()}
`,
      "svelte.config.js": "export default {};\n",
    });

    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toMatchObject({ status: "initialized" });
    const snapshot = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toMatchObject({ status: "unchanged" });
    expect(fixture.files).toEqual(snapshot);
  });

  it.each([
    {
      nested: `{#if true}
  <script type="application/ld+json">{"x":1}</script>
{/if}`,
      shape: "an if-block JSON-LD script",
    },
    {
      nested: `{#snippet schema()}
  <script type="text/plain">not valid JavaScript = ;</script>
{/snippet}`,
      shape: "a snippet raw script",
    },
    {
      nested: `{#if count++ / 2}
  <script type="text/plain">not valid JavaScript = ;</script>
{/if}`,
      shape: "a raw script below postfix division",
    },
  ])("ignores $shape when locating component scripts", async ({ nested }) => {
    const fixture = fixturePorts({
      "package.json": manifest({ "@sveltejs/kit": "latest" }),
      "pnpm-lock.yaml": "",
      "src/routes/+layout.svelte": `<script lang="ts">
  let count = 0;
  let { children } = $props();
</script>
${nested}
{@render children()}
`,
      "svelte.config.js": "export default {};\n",
    });

    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toMatchObject({ status: "initialized" });
    const snapshot = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).resolves.toMatchObject({ status: "unchanged" });
    expect(fixture.files).toEqual(snapshot);
  });

  it.each([
    {
      expression: '<p>{"{@render children()}"}</p>',
      shape: "a quoted expression string",
    },
    {
      expression: "<p>{`{@render children()}`}</p>",
      shape: "a template-literal expression",
    },
    {
      expression: '<p>{foo! / 2 ? "{@render children()}" : ""}</p>',
      shape: "a quoted expression after TypeScript non-null division",
    },
    {
      expression:
        "<p>{[.../}{@render children()}/.exec(text) ?? []].length}</p>",
      shape: "a regex expression after spread",
    },
    {
      expression:
        "<p>{(() => { if (true) /}}{@render children()}/.test(text); return 1; })()}</p>",
      shape: "a regex expression after a control head",
    },
    {
      expression:
        "<p>{(() => { {} /}}{@render children()}/.test(text); return 1; })()}</p>",
      shape: "a regex expression after a statement block",
    },
  ])(
    "does not rewrite $shape as a Svelte render tag",
    async ({ expression }) => {
      const fixture = fixturePorts({
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const text = "";
  let { children } = $props();
</script>
${expression}
`,
        "svelte.config.js": "export default {};\n",
      });
      const before = new Map(fixture.files);

      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).rejects.toThrow(CliConflictError);
      expect(fixture.files).toEqual(before);
      expect(fixture.commands).toHaveLength(0);
    },
  );

  it.each([
    {
      entryPath: "src/main.tsx",
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";
const OpenCookieRoot = ({ children }) => children;
createRoot(document.getElementById("root")).render(<App />);
`,
      },
      name: "React OpenCookieRoot",
    },
    {
      entryPath: "src/main.tsx",
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";
if (globalThis.name) {
  var OpenCookieRoot = undefined;
}
createRoot(document.getElementById("root")).render(<App />);
void OpenCookieRoot;
`,
      },
      name: "module-hoisted React OpenCookieRoot",
    },
    {
      entryPath: "src/main.ts",
      files: {
        "package.json": manifest({ vite: "latest", vue: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";
const openCookiePlugin = {};
createApp(App).mount("#app");
`,
      },
      name: "Vue openCookiePlugin",
    },
    {
      entryPath: "src/main.ts",
      files: {
        "package.json": manifest({ vite: "latest", vue: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";
function initializeOpenCookie() {}
createApp(App).mount("#app");
`,
      },
      name: "Vue initializeOpenCookie",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";
const OpenCookieRoot = ({ children }: { children: ReactNode }) => children;
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
}
`,
        "app/page.tsx": "export default function Page() { return null; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "Next OpenCookieRoot",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";
export default function RootLayout({ children, OpenCookieRoot }: {
  children: ReactNode;
  OpenCookieRoot: ({ children }: { children: ReactNode }) => ReactNode;
}) {
  return <html><body>{children}</body></html>;
}
`,
        "app/page.tsx": "export default function Page() { return null; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "Next App parameter OpenCookieRoot",
    },
    {
      entryPath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `import type { ReactNode } from "react";
export default (function OpenCookieRoot({ children }: { children: ReactNode }) {
  return <html><body>{children}</body></html>;
});
`,
        "app/page.tsx": "export default function Page() { return null; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "Next App function self-binding OpenCookieRoot",
    },
    {
      entryPath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `export default function App({ Component, pageProps }) {
  const OpenCookieRoot = Component;
  return <Component {...pageProps} />;
}
`,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
      },
      name: "Next Pages local OpenCookieRoot",
    },
    {
      entryPath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `export default (function OpenCookieRoot({ Component, pageProps }) {
  return <Component {...pageProps} />;
});
`,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
      },
      name: "Next Pages function self-binding OpenCookieRoot",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const OpenCookieProvider = "consumer-owned";
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
<Wrapper let:item={OpenCookieProvider}>
  {@render children()}
</Wrapper>
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte aliased slot OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
<Wrapper let:item={OpenCookieProvider!}>
  {@render children()}
</Wrapper>
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte non-null aliased slot OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
<Wrapper let:item={OpenCookieProvider as any}>
  {@render children()}
</Wrapper>
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte asserted aliased slot OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
<Wrapper let:item={({ OpenCookieProvider } as any)}>
  {@render children()}
</Wrapper>
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte object-pattern slot OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
<Wrapper let:item={([OpenCookieProvider] as any)}>
  {@render children()}
</Wrapper>
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte array-pattern slot OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script module lang="ts">
  const OpenCookieProvider = "consumer-owned";
</script>
<script lang="ts">
  let { children } = $props();
</script>
{@render children()}
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte module OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{#each [null] as OpenCookieProvider}
  {@render children()}
{/each}
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte each-block OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const foo = 4;
  const items = [null];
  let { children } = $props();
</script>
{#each (foo! / 2 ? items : []) as OpenCookieProvider}
  {@render children()}
{/each}
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte non-null division each OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const foo = null;
  const items = [{}];
  let { children } = $props();
</script>
{#each items as { OpenCookieProvider = foo as unknown }}
  {@render children()}
{/each}
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte typed each-pattern OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  const items = [null];
  let { children } = $props();
</script>
{#each items as OpenCookieProvider (OpenCookieProvider as object)}
  {@render children()}
{/each}
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte keyed typed each OpenCookieProvider",
    },
    {
      entryPath: "src/routes/+layout.svelte",
      files: {
        "package.json": manifest({ "@sveltejs/kit": "latest" }),
        "pnpm-lock.yaml": "",
        "src/routes/+layout.svelte": `<script lang="ts">
  let { children } = $props();
</script>
{#if true}
  {@const { x = 1, OpenCookieProvider } = { x: 1, OpenCookieProvider: null }}
  {@render children()}
{/if}
`,
        "svelte.config.js": "export default {};\n",
      },
      name: "Svelte const-pattern OpenCookieProvider",
    },
    {
      entryPath: "astro.config.mjs",
      files: {
        "astro.config.mjs": `import { defineConfig } from "astro/config";
const openCookie = () => ({ name: "consumer-owned" });
export default defineConfig({});
`,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "Astro openCookie",
    },
  ])(
    "refuses a consumer-owned $name binding before writes",
    async ({ entryPath, files }) => {
      const fixture = fixturePorts(files);
      const before = new Map(fixture.files);
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).rejects.toThrow(CliConflictError);
      expect(fixture.files.get(entryPath)).toBe(before.get(entryPath));
      expect(fixture.files).toEqual(before);
      expect(fixture.commands).toHaveLength(0);
    },
  );

  it.each([
    {
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "./custom-renderer";
import App from "./App.tsx";
createRoot(document.getElementById("root")).render(<App />);
`,
      },
      name: "React createRoot imported from another module",
    },
    {
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";
function App() { return null; }
createRoot(document.getElementById("root")).render(<App />);
`,
      },
      name: "React App duplicated after the correct import",
    },
    {
      files: {
        "package.json": manifest({ react: "latest", vite: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.tsx": `import { createRoot } from "react-dom/client";
import App from "./App.tsx";
if (globalThis.name) {
  var createRoot = () => ({ render: () => undefined });
}
createRoot(document.getElementById("root")).render(<App />);
`,
      },
      name: "React createRoot shadowed after the correct import",
    },
    {
      files: {
        "package.json": manifest({ vite: "latest", vue: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.ts": `import { createApp } from "./custom-vue";
import App from "./App.vue";
createApp(App).mount("#app");
`,
      },
      name: "Vue createApp imported from another module",
    },
    {
      files: {
        "package.json": manifest({ vite: "latest", vue: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";
const App = {};
createApp(App).mount("#app");
`,
      },
      name: "Vue App duplicated after the correct import",
    },
    {
      files: {
        "package.json": manifest({ vite: "latest", vue: "latest" }),
        "pnpm-lock.yaml": "",
        "src/main.ts": `import { createApp } from "vue";
import App from "./App.vue";
if (globalThis.name) {
  var createApp = () => ({ mount: () => undefined, use: () => undefined });
}
createApp(App).mount("#app");
`,
      },
      name: "Vue createApp shadowed after the correct import",
    },
  ])("refuses $name before writes", async ({ files }) => {
    const fixture = fixturePorts(files);
    const before = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);
    expect(fixture.files).toEqual(before);
    expect(fixture.commands).toHaveLength(0);
  });

  it.each([
    {
      activePath: "app/layout.tsx",
      files: {
        "app/layout.tsx": `export default function Layout({ children }) {
  return <html><body>{children}</body></html>;
}
`,
        "app/page.tsx": "export default function Page() { return null; }\n",
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pnpm-lock.yaml": "",
        "src/app/layout.tsx":
          "export default function Stale() { return null; }\n",
        "src/app/page.tsx":
          "export default function StalePage() { return null; }\n",
      },
      ignoredPath: "src/app/layout.tsx",
      providerPath: "app/opencookie-provider.tsx",
    },
    {
      activePath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `export default function App({ Component, pageProps }) {
  return <Component {...pageProps} />;
}
`,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
        "src/pages/_app.tsx":
          "export default function Stale() { return null; }\n",
        "src/pages/index.tsx":
          "export default function StalePage() { return null; }\n",
      },
      ignoredPath: "src/pages/_app.tsx",
      providerPath: "opencookie-provider.tsx",
    },
  ])(
    "wires $activePath and ignores the stale src tree",
    async ({ activePath, files, ignoredPath, providerPath }) => {
      const fixture = fixturePorts(files);
      const ignoredBefore = fixture.files.get(ignoredPath);
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).resolves.toMatchObject({ status: "initialized" });
      expect(fixture.files.get(activePath)).toContain("opencookie:init");
      expect(fixture.files.get(ignoredPath)).toBe(ignoredBefore);
      expect(fixture.files.has(providerPath)).toBe(true);
      expect(fixture.files.has(`src/${providerPath}`)).toBe(false);
    },
  );

  it.each([
    {
      entryPath: "astro.config.mjs",
      files: {
        "astro.config.mjs": legacyAstroConfig,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      expectedMarkers: [
        "// opencookie:init:import",
        "// /opencookie:init:import",
        "// opencookie:init:config",
        "// /opencookie:init:config",
      ],
      name: "Astro",
    },
    {
      entryPath: "pages/_app.tsx",
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": legacyNextPagesGeneratedContent,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
      },
      expectedMarkers: [
        "// opencookie:init:generated",
        "// /opencookie:init:generated",
      ],
      name: "Next Pages",
    },
  ])(
    "migrates exact legacy $name markers and is stable thereafter",
    async ({ entryPath, expectedMarkers, files }) => {
      const fixture = fixturePorts(files);
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).resolves.toMatchObject({ status: "initialized" });
      const migrated = fixture.files.get(entryPath) ?? "";
      for (const marker of expectedMarkers) expect(migrated).toContain(marker);
      const snapshot = new Map(fixture.files);
      await expect(
        initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
      ).resolves.toMatchObject({ status: "unchanged" });
      expect(fixture.files).toEqual(snapshot);
    },
  );

  it.each([
    {
      files: {
        "astro.config.mjs": legacyAstroConfig.replace(
          'entrypoint: "/src/opencookie.client.ts"',
          'entrypoint: "/src/consumer.client.ts"',
        ),
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "an altered Astro legacy block",
    },
    {
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `${legacyNextPagesGeneratedContent}export const consumerOwned = true;\n`,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
      },
      name: "an altered Next Pages legacy file",
    },
    {
      files: {
        "astro.config.mjs": `// opencookie:init
import openCookie from "@opencookie-dev/astro";
// /opencookie:init
import { defineConfig } from "astro/config";
export default defineConfig({
  integrations: [openCookie({ entrypoint: "/src/opencookie.client.ts" })],
});
`,
        "package.json": manifest({ astro: "latest" }),
        "pnpm-lock.yaml": "",
      },
      name: "a malformed single-pair Astro legacy block",
    },
    {
      files: {
        "package.json": manifest({ next: "latest", react: "latest" }),
        "pages/_app.tsx": `// opencookie:init
import { OpenCookieRoot } from "./opencookie-provider.js";
// /opencookie:init
export default function App({ Component, pageProps }) {
  return <OpenCookieRoot><Component {...pageProps} /></OpenCookieRoot>;
}
`,
        "pages/index.tsx": "export default function Page() { return null; }\n",
        "pnpm-lock.yaml": "",
      },
      name: "a malformed single-pair Next Pages legacy block",
    },
  ])("refuses $name instead of broad legacy acceptance", async ({ files }) => {
    const fixture = fixturePorts(files);
    const before = new Map(fixture.files);
    await expect(
      initializeProject(fixture.ports, { projectRoot: "/app", yes: true }),
    ).rejects.toThrow(CliConflictError);
    expect(fixture.files).toEqual(before);
    expect(fixture.commands).toHaveLength(0);
  });
});

describe("browser binding integration", () => {
  it.each([
    "src/opencookie.tsx",
    "src/opencookie.ts",
    "app/opencookie-provider.tsx",
    "opencookie-provider.tsx",
    "opencookie-store.ts",
    "src/lib/OpenCookieProvider.svelte",
    "src/opencookie.start.ts",
  ])("owns the vanilla browser lifecycle from %s", async (integrationPath) => {
    const matchingCase = wiringCases.find(({ entryPath }) => {
      const mapping: Readonly<Record<string, string>> = {
        "src/main.tsx": "src/opencookie.tsx",
        "src/main.ts": "src/opencookie.ts",
        "app/layout.tsx": "app/opencookie-provider.tsx",
        "pages/_app.tsx": "opencookie-provider.tsx",
        "nuxt.config.ts": "opencookie-store.ts",
        "src/routes/+layout.svelte": "src/lib/OpenCookieProvider.svelte",
        "astro.config.mjs": "src/opencookie.start.ts",
      };
      return mapping[entryPath] === integrationPath;
    });
    if (matchingCase === undefined) throw new Error("Missing wiring fixture");
    const fixture = fixturePorts(matchingCase.files);
    await initializeProject(fixture.ports, { projectRoot: "/app", yes: true });
    const integration = fixture.files.get(integrationPath) ?? "";
    expect(integration).toContain("createOpenCookieBrowserBinding");
    expect(integration).not.toContain("mountOpenCookie");
  });

  it("wires the pinned deferred bootstrap and inert demo into plain HTML", async () => {
    const fixture = fixturePorts(wiringCases[0]?.files ?? {});
    await initializeProject(fixture.ports, { projectRoot: "/site", yes: true });
    const html = fixture.files.get("index.html") ?? "";
    expect(html).toContain(
      '<script defer src="https://cdn.jsdelivr.net/npm/@opencookie-dev/vanilla@0.8.0/dist/auto.iife.js" integrity="sha384-SeTAY5ZpQt/m8ioqivsLNFW9sJSwARV7RZhTCgV9ltVhS0pVGbfO0BF2RPk0ghni" crossorigin="anonymous" data-oc-policy-version="policy-1" data-oc-storage-key="opencookie.consent" data-oc-purpose-id="analytics" data-oc-purpose-label="Analytics" data-oc-purpose-description="Understand aggregate site usage."></script>',
    );
    expect(html).toContain(
      '<script type="text/plain" data-src="/opencookie-demo.js" data-oc-resource="opencookie-demo-script" data-oc-category="analytics"></script>',
    );
    expect(fixture.files.get("opencookie-demo.js")).toContain(
      "__openCookieDemoRuns",
    );
    expect(html).not.toContain("/.opencookie/init.js");
    expect(fixture.files.has(".opencookie/init.js")).toBe(false);
  });
});
