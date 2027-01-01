import { CliConflictError } from "./conflict.js";
import { dirname, resolve } from "node:path";

import { parseSync, visitorKeys } from "oxc-parser";
import { parse, parseFragment } from "parse5";

import type {
  EntryFileSystem,
  CommandInvocation,
  CliPorts,
  GeneratedFile,
  ExistingFileEdit,
  InitializationPlan,
  InitializeProjectOptions,
  PlanInitializationOptions,
  FileSystemPort,
  PackageManager,
  SupportedFramework,
} from "./contracts.js";
import {
  detectFramework,
  detectPackageManager,
  mixedRouterAdvice,
  nextRouterPaths,
} from "./detect.js";
import {
  earlierGeneratedFiles,
  INIT_RECORD_PATH,
  initRecord,
  checkFiles,
  checkModuleSiblings,
} from "./init-record.js";
import { PathOutsideProjectError } from "./project-paths.js";
import {
  parseTemplate,
  plainStyle,
  templateImport,
  type Template,
} from "./templates.js";
import {
  demoScriptAsset,
  assetPath,
  linkedAssets,
  plainDemoResource,
  plainNextSteps,
  selfHostedAssets,
  type PlainHtmlAssets,
} from "./plain-assets.js";
import { PUBLISHED_LOADERS } from "./published-loaders.js";

/** Result of an initialization attempt. @public */
export type InitializeProjectResult =
  | { readonly status: "cancelled" }
  | {
      readonly framework: SupportedFramework;
      readonly status: "initialized" | "unchanged";
    };

/** Maps a package manager to its argument-safe dependency command. @public */
export function buildInstallCommand(
  packageManager: PackageManager,
  packages: readonly string[],
): CommandInvocation {
  return {
    args: [packageManager === "npm" ? "install" : "add", ...packages],
    command: packageManager,
  };
}

const frameworkLabels: Readonly<Record<SupportedFramework, string>> = {
  astro: "Astro",
  "next-app": "Next.js App Router",
  "next-pages": "Next.js Pages Router",
  nuxt: "Nuxt",
  "plain-html": "plain HTML",
  "react-vite": "React with Vite",
  sveltekit: "SvelteKit",
  "vue-vite": "Vue with Vite",
};

const frameworkPackages: Readonly<
  Record<SupportedFramework, readonly string[]>
> = {
  astro: [
    "@opencookie-dev/core",
    "@opencookie-dev/astro",
    "@opencookie-dev/vanilla",
  ],
  "next-app": [
    "@opencookie-dev/core",
    "@opencookie-dev/next",
    "@opencookie-dev/vanilla",
  ],
  "next-pages": [
    "@opencookie-dev/core",
    "@opencookie-dev/next",
    "@opencookie-dev/vanilla",
  ],
  nuxt: [
    "@opencookie-dev/core",
    "@opencookie-dev/nuxt",
    "@opencookie-dev/vanilla",
  ],
  "plain-html": ["@opencookie-dev/vanilla"],
  "react-vite": [
    "@opencookie-dev/core",
    "@opencookie-dev/react",
    "@opencookie-dev/vanilla",
  ],
  sveltekit: [
    "@opencookie-dev/core",
    "@opencookie-dev/svelte",
    "@opencookie-dev/vanilla",
  ],
  "vue-vite": [
    "@opencookie-dev/core",
    "@opencookie-dev/vanilla",
    "@opencookie-dev/vue",
  ],
};

const policyTemplate = `import { definePolicy } from "@opencookie-dev/core";

export const consentDurationMs = 180 * 24 * 60 * 60 * 1000;
const retentionId = \`duration-\${consentDurationMs}-ms\`;

// opencookie policy install replaces this file with the policy you published,
// keeping these two exports, so the runtime always enforces that policy.
export const catalogueRevision = "catalogue-1";
export const policyVersion = "policy-1";

const result = definePolicy({
  categories: [
    { id: "optional", purposeIds: ["analytics"] },
  ],
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "aggregate-measurement" }],
  presentationRootCategoryIds: ["optional"],
  providers: [{ id: "site-operator" }],
  purposes: [
    {
      dataCategoryIds: ["usage-event"],
      id: "analytics",
      label: "Analytics",
      disclosure: "Helps understand aggregate site usage when consent is granted.",
      operationIds: ["aggregate-measurement"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: [retentionId],
    },
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: retentionId }],
});

if (!result.ok) {
  const issues = result.issues
    .map((issue) => \`\${issue.code} at \${issue.path}\`)
    .join(", ");
  throw new Error(\`The OpenCookie starter policy is invalid: \${issues}.\`);
}

export const openCookiePolicy = result.policy;
`;

const configTemplate = `import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  defineResourcePolicy,
} from "@opencookie-dev/core";
import type { OpenCookieBrowserClientPorts } from "@opencookie-dev/vanilla";

import {
  catalogueRevision,
  consentDurationMs,
  openCookiePolicy,
  policyVersion,
} from "./opencookie.policy.js";

const resourceResult = defineResourcePolicy({
  policy: openCookiePolicy,
  resources: [
    {
      access: "optional",
      id: "opencookie-demo-script",
      purposeIds: ["analytics"],
      serviceId: "opencookie-demo-service",
    },
  ],
  services: [{ id: "opencookie-demo-service" }],
});

if (!resourceResult.ok) {
  const issues = resourceResult.issues
    .map((issue) => \`\${issue.code} at \${issue.path}\`)
    .join(", ");
  throw new Error(
    \`The OpenCookie starter resource policy is invalid: \${issues}.\`,
  );
}
const resourcePolicy = resourceResult.resourcePolicy;

const policySnapshot = createPolicySnapshot({
  catalogueRevision,
  policy: openCookiePolicy,
  policyVersion,
});

export function createOpenCookieClient(ports: OpenCookieBrowserClientPorts) {
  return createOpenCookie({
    consentDurationMs,
    idGenerator: ports.idGenerator,
    now: ports.now,
    policyHistory: [policySnapshot],
    policySnapshot,
    reconcile: ports.reconcile,
    resourcePolicy,
    store: createLocalStorageDecisionStore({
      key: "opencookie.consent",
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: ports.storage,
    }),
  });
}
`;

function configurationTemplate(framework: SupportedFramework): string {
  return framework === "next-app" || framework === "next-pages"
    ? configTemplate.replace(
        'from "./opencookie.policy.js";',
        'from "./opencookie.policy";',
      )
    : configTemplate;
}

function demoScriptAssetPath(framework: SupportedFramework): string {
  return framework === "sveltekit"
    ? "static/opencookie-demo.js"
    : "public/opencookie-demo.js";
}

const currentLoaderIntegrity =
  "sha384-SeTAY5ZpQt/m8ioqivsLNFW9sJSwARV7RZhTCgV9ltVhS0pVGbfO0BF2RPk0ghni";
const plainCdnBootstrapScript =
  '<script defer src="https://cdn.jsdelivr.net/npm/@opencookie-dev/vanilla@0.7.3/dist/auto.iife.js" integrity="sha384-SeTAY5ZpQt/m8ioqivsLNFW9sJSwARV7RZhTCgV9ltVhS0pVGbfO0BF2RPk0ghni" crossorigin="anonymous" data-oc-policy-version="policy-1" data-oc-storage-key="opencookie.consent" data-oc-purpose-id="analytics" data-oc-purpose-label="Analytics" data-oc-purpose-description="Understand aggregate site usage."></script>';

// A published 0.4.9 run could stop after the snippet, before the page edit.
// Keep only a complete generated starter with a known published loader pin.
function releasedSnippet(snippet: string, source: string) {
  const loader = markupVisits(parseMarkup(snippet, true))
    .map(({ node }) => node)
    .find(isOwnLoader);
  const url = loader && markupAttributes(loader).get("src");
  const release = url && CDN_BOOTSTRAP_SOURCE.exec(url)?.[1];
  const hash = release && PUBLISHED_LOADERS[release];
  if (!url || !hash) return undefined;
  const script = plainCdnBootstrapScript
    .replace(source, url)
    .replace(/sha384-[A-Za-z\d+/]{64}/u, hash);
  const markup = script + "\n" + plainDemoResource;
  return snippet === markup + "\n" ? markup : undefined;
}

async function plainHtmlAssets(
  options: PlanInitializationOptions,
  template: Template,
  snippet?: string,
): Promise<PlainHtmlAssets> {
  if (options.selfHost !== true) {
    const bootstrapSource =
      "https://cdn.jsdelivr.net/npm/@opencookie-dev/vanilla@0.7.3/dist/auto.iife.js";
    const style = await plainStyle(template, bootstrapSource);
    const markup = [plainCdnBootstrapScript, style.link, plainDemoResource]
      .filter(Boolean)
      .join("\n");
    const released = snippet && releasedSnippet(snippet, bootstrapSource);
    return {
      bootstrapIntegrity: currentLoaderIntegrity,
      bootstrapSource,
      files: [{ content: demoScriptAsset, path: "opencookie-demo.js" }],
      markup: released || markup,
      selfHosted: false,
    };
  }
  return selfHostedAssets(options, template);
}

const imperativeDemoResource = `const openCookieDemoResourceSelector =
  'script[type="text/plain"][data-src="/opencookie-demo.js"][data-oc-resource="opencookie-demo-script"][data-oc-category="analytics"]';

function installOpenCookieDemoResource(): () => void {
  if (document.querySelector(openCookieDemoResourceSelector) !== null) {
    return () => undefined;
  }
  const source = document.createElement("script");
  source.type = "text/plain";
  source.dataset["src"] = "/opencookie-demo.js";
  source.dataset["ocResource"] = "opencookie-demo-script";
  source.dataset["ocCategory"] = "analytics";
  document.body.append(source);
  return () => source.remove();
}
`;

function reactIntegration(importPath: string, packageName: string): string {
  return `"use client";

import { OpenCookieProvider } from "${packageName}";
import { createOpenCookieBrowserBinding } from "@opencookie-dev/vanilla";
import { useEffect, useState, type ReactNode } from "react";

import { createOpenCookieClient } from "${importPath}";

function reportOpenCookieError(error: unknown): void {
  console.error("OpenCookie browser initialization failed.", error);
}

export function OpenCookieRoot({ children }: { children: ReactNode }) {
  const [binding] = useState(() => createOpenCookieBrowserBinding({
    createClient: createOpenCookieClient,
  }));
  useEffect(() => {
    const mounted = binding.mount({ onError: reportOpenCookieError });
    void mounted.ready.catch(reportOpenCookieError);
    return mounted.destroy;
  }, [binding]);
  return (
    <OpenCookieProvider store={binding.client}>
      {children}
      <script
        type="text/plain"
        data-src="/opencookie-demo.js"
        data-oc-resource="opencookie-demo-script"
        data-oc-category="analytics"
      ></script>
    </OpenCookieProvider>
  );
}
`;
}

async function nextRouterRoot(fs: FileSystemPort, router: "pages" | "app") {
  const root = (await nextRouterPaths(fs))[router];
  if (root) return root;
  throw new CliConflictError([`${router}/page.tsx`]);
}

function integrationFiles(
  framework: SupportedFramework,
  fileSystem: FileSystemPort,
  plainAssets?: PlainHtmlAssets,
): Promise<readonly GeneratedFile[]> {
  switch (framework) {
    case "react-vite":
      return Promise.resolve([
        {
          content: reactIntegration(
            "../opencookie.config.js",
            "@opencookie-dev/react",
          ),
          path: "src/opencookie.tsx",
        },
      ]);
    case "vue-vite":
      return Promise.resolve([
        {
          content: `import { createOpenCookiePlugin } from "@opencookie-dev/vue";
import {
  createOpenCookieBrowserBinding,
  type MountedOpenCookie,
  type OpenCookieBrowserBinding,
} from "@opencookie-dev/vanilla";
import type { App, Plugin } from "vue";

import { createOpenCookieClient } from "../opencookie.config.js";

${imperativeDemoResource}
let latestReady: Promise<void> | undefined;

function reportOpenCookieError(error: unknown): void {
  console.error("OpenCookie browser initialization failed.", error);
}

export const openCookiePlugin: Plugin = Object.freeze({
  install(app: App): void {
    const binding: OpenCookieBrowserBinding = createOpenCookieBrowserBinding({
      createClient: createOpenCookieClient,
    });
    app.use(createOpenCookiePlugin(binding.client));
    const removeDemoResource = installOpenCookieDemoResource();
    let mounted: MountedOpenCookie;
    try {
      mounted = binding.mount({ onError: reportOpenCookieError });
    } catch (error) {
      removeDemoResource();
      throw error;
    }
    const ready = mounted.ready.catch(reportOpenCookieError);
    latestReady = ready;
    app.onUnmount(() => {
      mounted.destroy();
      removeDemoResource();
      if (latestReady === ready) latestReady = undefined;
    });
  },
});

export function initializeOpenCookie(): Promise<void> {
  return latestReady ?? Promise.reject(
    new Error("Install the OpenCookie Vue plugin before initialization."),
  );
}
`,
          path: "src/opencookie.ts",
        },
      ]);
    case "next-app":
      return nextRouterRoot(fileSystem, "app").then((root) => {
        const usesSrc = root.startsWith("src/");
        const path = `${root}/opencookie-provider.tsx`;
        return [
          {
            content: reactIntegration(
              usesSrc ? "../../opencookie.config" : "../opencookie.config",
              "@opencookie-dev/next",
            ),
            path,
          },
        ];
      });
    case "next-pages":
      return nextRouterRoot(fileSystem, "pages").then((root) => {
        const usesSrc = root.startsWith("src/");
        const path = usesSrc
          ? "src/opencookie-provider.tsx"
          : "opencookie-provider.tsx";
        return [
          {
            content: reactIntegration(
              usesSrc ? "../opencookie.config" : "./opencookie.config",
              "@opencookie-dev/next",
            ),
            path,
          },
        ];
      });
    case "nuxt":
      return Promise.resolve([
        {
          content: `import type { OpenCookieNuxtApp } from "@opencookie-dev/nuxt/runtime";
import {
  createOpenCookieBrowserBinding,
  type MountedOpenCookie,
} from "@opencookie-dev/vanilla";

import { createOpenCookieClient } from "./opencookie.config.js";

${imperativeDemoResource}
function reportOpenCookieError(error: unknown): void {
  console.error("OpenCookie browser initialization failed.", error);
}

export default function createOpenCookieStore(nuxtApp: OpenCookieNuxtApp) {
  const binding = createOpenCookieBrowserBinding({
    createClient: createOpenCookieClient,
  });
  let mounted: MountedOpenCookie | undefined;
  let removeDemoResource: (() => void) | undefined;

  nuxtApp.hook("app:mounted", () => {
    removeDemoResource = installOpenCookieDemoResource();
    try {
      mounted = binding.mount({ onError: reportOpenCookieError });
    } catch (error) {
      removeDemoResource();
      removeDemoResource = undefined;
      throw error;
    }
    return mounted.ready.catch(reportOpenCookieError);
  });
  nuxtApp.vueApp.onUnmount(() => {
    mounted?.destroy();
    removeDemoResource?.();
    mounted = undefined;
    removeDemoResource = undefined;
  });

  return binding.client;
}
`,
          path: "opencookie-store.ts",
        },
      ]);
    case "sveltekit":
      return Promise.resolve([
        {
          content: `<script lang="ts">
  import { setOpenCookieContext } from "@opencookie-dev/svelte";
  import { createOpenCookieBrowserBinding } from "@opencookie-dev/vanilla";
  import { onMount } from "svelte";
  import type { Snippet } from "svelte";
  import { createOpenCookieClient } from "../../opencookie.config.js";

  let { children }: { children: Snippet } = $props();

  const binding = createOpenCookieBrowserBinding({
    createClient: createOpenCookieClient,
  });
  setOpenCookieContext(binding.client);

  function reportOpenCookieError(error: unknown): void {
    console.error("OpenCookie browser initialization failed.", error);
  }

  onMount(() => {
    const mounted = binding.mount({ onError: reportOpenCookieError });
    void mounted.ready.catch(reportOpenCookieError);
    return mounted.destroy;
  });
</script>

<svelte:element
  this={"script"}
  type="text/plain"
  data-src="/opencookie-demo.js"
  data-oc-resource="opencookie-demo-script"
  data-oc-category="analytics"
></svelte:element>
{@render children()}
`,
          path: "src/lib/OpenCookieProvider.svelte",
        },
      ]);
    case "astro":
      return Promise.resolve([
        {
          content: `import {
  createOpenCookieBrowserBinding,
  type MountedOpenCookie,
} from "@opencookie-dev/vanilla";

import { createOpenCookieClient } from "../opencookie.config.js";

${imperativeDemoResource}
const binding = createOpenCookieBrowserBinding({
  createClient: createOpenCookieClient,
});
let mounted: MountedOpenCookie | undefined;
let removeDemoResource: (() => void) | undefined;

function reportOpenCookieError(error: unknown): void {
  console.error("OpenCookie browser initialization failed.", error);
}

function startOpenCookiePage(): void {
  if (mounted !== undefined) return;
  removeDemoResource = installOpenCookieDemoResource();
  try {
    mounted = binding.mount({ onError: reportOpenCookieError });
  } catch (error) {
    removeDemoResource();
    removeDemoResource = undefined;
    throw error;
  }
  void mounted.ready.catch(reportOpenCookieError);
}

function stopOpenCookiePage(): void {
  if (mounted !== undefined) mounted.destroy();
  removeDemoResource?.();
  mounted = undefined;
  removeDemoResource = undefined;
}

document.addEventListener("astro:before-swap", stopOpenCookiePage);
document.addEventListener("astro:page-load", startOpenCookiePage);
startOpenCookiePage();
`,
          path: "src/opencookie.client.ts",
        },
        {
          content: `import openCookie from "@opencookie-dev/astro";

export default openCookie({ entrypoint: "/src/opencookie.client.ts" });
`,
          path: "opencookie.astro.config.mjs",
        },
      ]);
    case "plain-html":
      if (plainAssets === undefined) {
        throw new Error(
          "Plain HTML assets were not prepared. Init cannot continue with this installation.",
        );
      }
      return Promise.resolve([
        {
          content: `${plainAssets.markup}\n`,
          path: ".opencookie/snippet.html",
        },
      ]);
  }
}

interface WiringChanges {
  readonly manualEntry?: string;
  readonly edits: readonly ExistingFileEdit[];
  readonly files: readonly GeneratedFile[];
  readonly managedPaths?: readonly string[];
}

function edit(
  path: string,
  expectedContent: string,
  content: string,
): ExistingFileEdit {
  return { content, expectedContent, path };
}

function validateExistingMarker(
  path: string,
  content: string,
  expectedFragments: Readonly<
    Record<string, string | ((block: string) => boolean)>
  >,
  validateWiring: (ranges: ReadonlyMap<string, SourceRange>) => boolean,
): boolean {
  const markers = sourceMarkers(path, content);
  if (markers.length === 0) return false;
  const stack: SourceMarker[] = [];
  const seen = new Set<string>();
  const ownedRanges = new Map<string, SourceRange>();
  for (const marker of markers) {
    if (!marker.closing) {
      if (seen.has(marker.label)) throw new CliConflictError([path]);
      seen.add(marker.label);
      stack.push(marker);
    } else {
      const opening = stack.pop();
      if (opening?.label !== marker.label) {
        throw new CliConflictError([path]);
      }
      ownedRanges.set(marker.label, {
        end: marker.start,
        start: opening.end,
      });
    }
  }
  if (stack.length > 0) {
    throw new CliConflictError([path]);
  }
  const expectedLabels = Object.keys(expectedFragments);
  if (
    seen.size !== expectedLabels.length ||
    expectedLabels.some((label) => !seen.has(label))
  ) {
    throw new CliConflictError([path]);
  }
  for (const [label, fragment] of Object.entries(expectedFragments)) {
    const range = ownedRanges.get(label);
    const block = range && content.slice(range.start, range.end).trim();
    if (
      block === undefined ||
      !(typeof fragment === "string"
        ? block === fragment.trim()
        : fragment(block))
    ) {
      throw new CliConflictError([path]);
    }
  }
  if (validateWiring(ownedRanges)) return true;
  throw new CliConflictError([path]);
}

interface SourceRange {
  readonly end: number;
  readonly start: number;
}

interface ParsedJavaScript {
  readonly comments: readonly SourceComment[];
  readonly nodes: readonly SyntaxNodeVisit[];
  readonly parentByNode: WeakMap<SyntaxNode, SyntaxNode>;
  readonly program: SyntaxNode;
}

interface SourceComment extends SourceRange {
  readonly value: string;
}

type SyntaxNode = Readonly<Record<string, unknown>> & {
  readonly end: number;
  readonly start: number;
  readonly type: string;
};

interface SyntaxNodeVisit {
  readonly node: SyntaxNode;
  readonly parent?: SyntaxNode;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function isSyntaxNode(value: unknown): value is SyntaxNode {
  return (
    isRecord(value) &&
    typeof value["type"] === "string" &&
    typeof value["start"] === "number" &&
    typeof value["end"] === "number"
  );
}

function rangeContains(
  range: SourceRange,
  start: number,
  end: number,
): boolean {
  return range.start <= start && end <= range.end;
}

function syntaxVisits(program: SyntaxNode): {
  readonly parentByNode: WeakMap<SyntaxNode, SyntaxNode>;
  readonly visits: readonly SyntaxNodeVisit[];
} {
  const visits: SyntaxNodeVisit[] = [];
  const parentByNode = new WeakMap<SyntaxNode, SyntaxNode>();
  const pending: { readonly parent?: SyntaxNode; readonly node: SyntaxNode }[] =
    [{ node: program }];
  const visited = new WeakSet();
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) continue;
    if (visited.has(current.node)) continue;
    visited.add(current.node);
    if (current.parent !== undefined) {
      parentByNode.set(current.node, current.parent);
    }
    visits.push({
      node: current.node,
      ...(current.parent === undefined ? {} : { parent: current.parent }),
    });
    for (const key of visitorKeys[current.node.type] ?? []) {
      const value = current.node[key];
      if (Array.isArray(value)) {
        for (let index = value.length - 1; index >= 0; index -= 1) {
          const child: unknown = value[index];
          if (isSyntaxNode(child)) {
            pending.push({ node: child, parent: current.node });
          }
        }
      } else if (isSyntaxNode(value)) {
        pending.push({ node: value, parent: current.node });
      }
    }
  }
  return { parentByNode, visits };
}

function parseJavaScript(
  path: string,
  content: string,
  language: "ts" | "tsx" = path.endsWith(".ts") ? "ts" : "tsx",
): ParsedJavaScript {
  const parsed = parseSync(path, content, {
    lang: language,
    range: false,
    sourceType: "unambiguous",
  });
  if (parsed.errors.length > 0) throw new CliConflictError([path]);
  if (!isSyntaxNode(parsed.program)) throw new CliConflictError([path]);

  const comments = parsed.comments.map(({ end, start, value }) => ({
    end,
    start,
    value,
  }));
  const traversal = syntaxVisits(parsed.program);
  return {
    comments,
    nodes: traversal.visits,
    parentByNode: traversal.parentByNode,
    program: parsed.program,
  };
}

function childNode(node: SyntaxNode, key: string): SyntaxNode | undefined {
  const value = node[key];
  return isSyntaxNode(value) ? value : undefined;
}

function identifierName(node: SyntaxNode | undefined): string | undefined {
  return node?.type === "Identifier" && typeof node["name"] === "string"
    ? node["name"]
    : undefined;
}

function callArguments(node: SyntaxNode): readonly SyntaxNode[] {
  const values = node["arguments"];
  return Array.isArray(values) ? values.filter(isSyntaxNode) : [];
}

function nodeArray(node: SyntaxNode, key: string): readonly SyntaxNode[] {
  const value = node[key];
  return Array.isArray(value) ? value.filter(isSyntaxNode) : [];
}

const EXPRESSION_WRAPPERS = new Set([
  "ChainExpression",
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSInstantiationExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

function unwrapExpression(
  node: SyntaxNode | undefined,
): SyntaxNode | undefined {
  let current = node;
  const seen = new Set<SyntaxNode>();
  while (
    current !== undefined &&
    EXPRESSION_WRAPPERS.has(current.type) &&
    !seen.has(current)
  ) {
    seen.add(current);
    current = childNode(current, "expression");
  }
  return current;
}

function uniqueNode(path: string, nodes: readonly SyntaxNode[]): SyntaxNode {
  if (nodes.length !== 1) throw new CliConflictError([path]);
  return nodes[0] as SyntaxNode;
}

function spliceNode(
  content: string,
  node: SourceRange,
  replacement: string,
): string {
  return `${content.slice(0, node.start)}${replacement}${content.slice(node.end)}`;
}

const FUNCTION_NODE_TYPES = new Set([
  "ArrowFunctionExpression",
  "FunctionDeclaration",
  "FunctionExpression",
]);

function nearestFunction(
  node: SyntaxNode,
  parsed: ParsedJavaScript,
): SyntaxNode | undefined {
  let current = parsed.parentByNode.get(node);
  while (current !== undefined) {
    if (FUNCTION_NODE_TYPES.has(current.type)) return current;
    current = parsed.parentByNode.get(current);
  }
  return undefined;
}

function defaultExportFunction(
  path: string,
  parsed: ParsedJavaScript,
): SyntaxNode {
  const exported = uniqueNode(
    path,
    parsed.nodes
      .filter(
        ({ node, parent }) =>
          node.type === "ExportDefaultDeclaration" &&
          parent?.type === "Program",
      )
      .map(({ node }) => node),
  );
  let declaration = unwrapExpression(childNode(exported, "declaration"));
  const name = identifierName(declaration);
  if (name !== undefined) {
    if (!hasExclusiveModuleBinding(parsed, name))
      throw new CliConflictError([path]);
    for (const statement of nodeArray(parsed.program, "body")) {
      if (
        statement.type === "FunctionDeclaration" &&
        identifierName(childNode(statement, "id")) === name
      )
        declaration = statement;
      if (
        statement.type === "VariableDeclaration" &&
        statement["kind"] === "const"
      ) {
        const binding = nodeArray(statement, "declarations").find(
          (item) => identifierName(childNode(item, "id")) === name,
        );
        if (binding) declaration = unwrapExpression(childNode(binding, "init"));
      }
    }
  }
  if (declaration === undefined || !FUNCTION_NODE_TYPES.has(declaration.type)) {
    throw new CliConflictError([path]);
  }
  return declaration;
}

function directReturnArgument(
  path: string,
  parsed: ParsedJavaScript,
  functionNode: SyntaxNode,
): SyntaxNode {
  const body = unwrapExpression(childNode(functionNode, "body"));
  if (!body) throw new CliConflictError([path]);
  if (body.type !== "BlockStatement") {
    return body;
  }
  const returned = uniqueNode(
    path,
    parsed.nodes
      .filter(
        ({ node }) =>
          node.type === "ReturnStatement" &&
          nearestFunction(node, parsed) === functionNode,
      )
      .map(({ node }) => node),
  );
  if (parsed.parentByNode.get(returned) !== body)
    throw new CliConflictError([path]);
  const argument = unwrapExpression(childNode(returned, "argument"));
  if (argument === undefined) throw new CliConflictError([path]);
  return argument;
}

function jsxName(node: SyntaxNode | undefined): string | undefined {
  return node?.type === "JSXIdentifier" && typeof node["name"] === "string"
    ? node["name"]
    : undefined;
}

function jsxElementName(node: SyntaxNode | undefined): string | undefined {
  if (node?.type !== "JSXElement") return undefined;
  const opening = childNode(node, "openingElement");
  return opening === undefined
    ? undefined
    : jsxName(childNode(opening, "name"));
}

function jsxOpeningElement(node: SyntaxNode): SyntaxNode | undefined {
  return node.type === "JSXElement"
    ? childNode(node, "openingElement")
    : undefined;
}

function semanticJsxChildren(node: SyntaxNode): readonly SyntaxNode[] {
  return nodeArray(node, "children").filter(
    (child) =>
      child.type !== "JSXText" ||
      (typeof child["value"] === "string" && child["value"].trim().length > 0),
  );
}

function hasNoJsxAttributes(node: SyntaxNode): boolean {
  const opening = jsxOpeningElement(node);
  return opening !== undefined && nodeArray(opening, "attributes").length === 0;
}

function isJsxDescendant(
  parsed: ParsedJavaScript,
  child: SyntaxNode,
  ancestor: SyntaxNode,
): boolean {
  let current = child;
  while (current !== ancestor) {
    const parent = parsed.parentByNode.get(current);
    if (!parent || !nodeArray(parent, "children").includes(current))
      return false;
    current = parent;
  }
  return true;
}

function methodReceiver(
  call: SyntaxNode,
  method: string,
): SyntaxNode | undefined {
  if (call.type !== "CallExpression" || call["optional"]) return undefined;
  const member = childNode(call, "callee");
  if (
    member?.type !== "MemberExpression" ||
    member["computed"] ||
    member["optional"] ||
    identifierName(childNode(member, "property")) !== method
  )
    return undefined;
  return unwrapExpression(childNode(member, "object"));
}

function vueReceiver(node: SyntaxNode | undefined): SyntaxNode | undefined {
  let receiver = node;
  while (receiver?.type === "CallExpression") {
    const member = childNode(receiver, "callee");
    if (
      member?.type !== "MemberExpression" ||
      member["computed"] ||
      member["optional"] ||
      receiver["optional"]
    )
      break;
    receiver = unwrapExpression(childNode(member, "object"));
  }
  return receiver;
}

// Resolve the factory from its value import, including a renamed import.
function isRootFactory(
  parsed: ParsedJavaScript,
  node: SyntaxNode,
  vue: boolean,
): boolean {
  if (node.type !== "CallExpression" || node["optional"]) return false;
  const direct = identifierName(childNode(node, "callee"));
  const receiver = vue
    ? undefined
    : identifierName(methodReceiver(node, "createRoot"));
  if (!direct && !receiver) return false;
  return nodeArray(parsed.program, "body").some((statement) => {
    if (
      statement.type !== "ImportDeclaration" ||
      statement["importKind"] === "type" ||
      literalString(childNode(statement, "source")) !==
        (vue ? "vue" : "react-dom/client")
    )
      return false;
    return nodeArray(statement, "specifiers").some((specifier) => {
      const name = identifierName(childNode(specifier, "local"));
      if (
        !name ||
        !hasExclusiveModuleBinding(parsed, name) ||
        !usesModuleBinding(parsed, node, name) ||
        specifier["importKind"] === "type"
      )
        return false;
      if (specifier.type === "ImportSpecifier")
        return (
          direct === name &&
          identifierName(childNode(specifier, "imported")) ===
            (vue ? "createApp" : "createRoot")
        );
      return receiver === name;
    });
  });
}

function isTopLevelDeclaration(
  parsed: ParsedJavaScript,
  variable: SyntaxNode,
): boolean {
  const parent = parsed.parentByNode.get(variable);
  return (
    parent === parsed.program ||
    (parent?.type === "ExportNamedDeclaration" &&
      parsed.parentByNode.get(parent) === parsed.program)
  );
}

// Follow the receiver of the call back to the imported factory.
function rootCall(path: string, parsed: ParsedJavaScript, vue: boolean) {
  const method = vue ? "mount" : "render";
  const bindings = moduleValueBindingNames(parsed);
  if (new Set(bindings).size !== bindings.length)
    throw new CliConflictError([path]);
  const create = uniqueNode(
    path,
    parsed.nodes
      .filter(({ node }) => isRootFactory(parsed, node, vue))
      .map(({ node }) => node),
  );
  const declaration = parsed.nodes.find(
    ({ node }) =>
      node.type === "VariableDeclarator" &&
      !(
        vue &&
        methodReceiver(
          unwrapExpression(childNode(node, "init")) ?? node,
          "mount",
        )
      ) &&
      (vue
        ? vueReceiver(unwrapExpression(childNode(node, "init")))
        : unwrapExpression(childNode(node, "init"))) === create,
  )?.node;
  const variable = declaration && parsed.parentByNode.get(declaration);
  const name = declaration && identifierName(childNode(declaration, "id"));
  if (
    declaration &&
    (!name ||
      variable?.["kind"] !== "const" ||
      !isTopLevelDeclaration(parsed, variable) ||
      !hasExclusiveModuleBinding(parsed, name))
  )
    throw new CliConflictError([path]);

  const call = uniqueNode(
    path,
    parsed.nodes
      .filter(({ node }) => {
        const receiver = methodReceiver(node, method);
        const root = vue ? vueReceiver(receiver) : receiver;
        return (
          root === create ||
          (name !== undefined && identifierName(root) === name)
        );
      })
      .map(({ node }) => node),
  );
  if (
    callArguments(call).length !== 1 ||
    callArguments(call)[0]?.type === "SpreadElement" ||
    (declaration && declaration.end > call.start)
  )
    throw new CliConflictError([path]);
  let statement = parsed.parentByNode.get(call);
  while (statement && EXPRESSION_WRAPPERS.has(statement.type))
    statement = parsed.parentByNode.get(statement);
  if (
    vue &&
    statement?.type === "VariableDeclarator" &&
    unwrapExpression(childNode(statement, "init")) === call
  ) {
    statement = parsed.parentByNode.get(statement);
    if (
      !statement ||
      statement.type !== "VariableDeclaration" ||
      nodeArray(statement, "declarations").length !== 1 ||
      !isTopLevelDeclaration(parsed, statement)
    )
      throw new CliConflictError([path]);
    statement =
      parsed.parentByNode.get(statement)?.type === "ExportNamedDeclaration"
        ? parsed.parentByNode.get(statement)
        : statement;
  }
  if (
    !statement ||
    ![
      "ExpressionStatement",
      "ExportNamedDeclaration",
      "VariableDeclaration",
    ].includes(statement.type) ||
    parsed.parentByNode.get(statement) !== parsed.program
  )
    throw new CliConflictError([path]);
  if (
    vue &&
    parsed.nodes.some(
      ({ node }) =>
        node.type === "AwaitExpression" &&
        node.start < statement.end &&
        !nearestFunction(node, parsed),
    )
  )
    throw new CliConflictError([path]);
  return { create, call, statement };
}

function jsxTree(path: string, node: SyntaxNode | undefined): SyntaxNode {
  if (node?.type !== "JSXElement" && node?.type !== "JSXFragment")
    throw new CliConflictError([path]);
  return node;
}

function renderArgument(path: string, parsed: ParsedJavaScript): SyntaxNode {
  const { call } = rootCall(path, parsed, false);
  return jsxTree(path, unwrapExpression(callArguments(call)[0]));
}

function literalString(node: SyntaxNode | undefined): string | undefined {
  if (node?.type === "Literal" && typeof node["value"] === "string") {
    return node["value"];
  }
  return undefined;
}

function hasNamedImport(
  parsed: ParsedJavaScript,
  source: string,
  importedName: string,
  localName = importedName,
): boolean {
  return parsed.nodes.some(({ node, parent }) => {
    if (node.type !== "ImportDeclaration" || parent?.type !== "Program") {
      return false;
    }
    if (node["importKind"] === "type") return false;
    if (literalString(childNode(node, "source")) !== source) return false;
    return nodeArray(node, "specifiers").some(
      (specifier) =>
        specifier.type === "ImportSpecifier" &&
        specifier["importKind"] !== "type" &&
        identifierName(childNode(specifier, "imported")) === importedName &&
        identifierName(childNode(specifier, "local")) === localName,
    );
  });
}

function hasDefaultImport(
  parsed: ParsedJavaScript,
  source: string,
  localName: string,
): boolean {
  return parsed.nodes.some(({ node, parent }) => {
    if (node.type !== "ImportDeclaration" || parent?.type !== "Program") {
      return false;
    }
    if (node["importKind"] === "type") return false;
    if (literalString(childNode(node, "source")) !== source) return false;
    return nodeArray(node, "specifiers").some(
      (specifier) =>
        specifier.type === "ImportDefaultSpecifier" &&
        identifierName(childNode(specifier, "local")) === localName,
    );
  });
}

function bindingPatternNames(node: SyntaxNode | undefined): readonly string[] {
  if (node === undefined) return [];
  const name = identifierName(node);
  if (name !== undefined) return [name];
  if (node.type === "AssignmentPattern") {
    return bindingPatternNames(childNode(node, "left"));
  }
  if (node.type === "RestElement") {
    return bindingPatternNames(childNode(node, "argument"));
  }
  if (node.type === "ArrayPattern") {
    return nodeArray(node, "elements").flatMap(bindingPatternNames);
  }
  if (node.type === "ObjectPattern") {
    return nodeArray(node, "properties").flatMap((property) =>
      property.type === "Property"
        ? bindingPatternNames(childNode(property, "value"))
        : bindingPatternNames(childNode(property, "argument")),
    );
  }
  return [];
}

function declarationBindingNames(node: SyntaxNode): readonly string[] {
  if (node.type === "ImportDeclaration") {
    return nodeArray(node, "specifiers").flatMap((specifier) =>
      bindingPatternNames(childNode(specifier, "local")),
    );
  }
  if (node.type === "VariableDeclaration") {
    return nodeArray(node, "declarations").flatMap((declaration) =>
      bindingPatternNames(childNode(declaration, "id")),
    );
  }
  if (
    node.type === "ClassDeclaration" ||
    node.type === "FunctionDeclaration" ||
    node.type === "TSDeclareFunction" ||
    node.type === "TSEnumDeclaration" ||
    node.type === "TSImportEqualsDeclaration" ||
    node.type === "TSInterfaceDeclaration" ||
    node.type === "TSModuleDeclaration" ||
    node.type === "TSTypeAliasDeclaration"
  ) {
    return bindingPatternNames(childNode(node, "id"));
  }
  return [];
}

function hasProgramVarScope(
  node: SyntaxNode,
  parsed: ParsedJavaScript,
): boolean {
  let current = parsed.parentByNode.get(node);
  while (current !== undefined) {
    if (current.type === "Program") return true;
    if (
      FUNCTION_NODE_TYPES.has(current.type) ||
      current.type === "StaticBlock" ||
      current.type === "TSModuleBlock"
    ) {
      return false;
    }
    current = parsed.parentByNode.get(current);
  }
  return false;
}

function moduleBindingNames(parsed: ParsedJavaScript): readonly string[] {
  const names: string[] = [];
  const directDeclarations = new Set<SyntaxNode>();
  for (const statement of nodeArray(parsed.program, "body")) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "ExportDefaultDeclaration"
        ? childNode(statement, "declaration")
        : statement;
    if (declaration === undefined) continue;
    directDeclarations.add(declaration);
    names.push(
      ...(declaration.type === "TSInterfaceDeclaration" ||
      declaration.type === "TSTypeAliasDeclaration"
        ? []
        : declarationBindingNames(declaration)),
    );
  }
  for (const { node } of parsed.nodes) {
    if (
      node.type !== "VariableDeclaration" ||
      node["kind"] !== "var" ||
      directDeclarations.has(node) ||
      !hasProgramVarScope(node, parsed)
    ) {
      continue;
    }
    names.push(...declarationBindingNames(node));
  }
  return names;
}

function valueDeclarationBindingNames(node: SyntaxNode): readonly string[] {
  if (
    node.type === "TSInterfaceDeclaration" ||
    node.type === "TSTypeAliasDeclaration" ||
    node["declare"] === true
  ) {
    return [];
  }
  if (node.type !== "ImportDeclaration") {
    return declarationBindingNames(node);
  }
  if (node["importKind"] === "type") return [];
  return nodeArray(node, "specifiers").flatMap((specifier) => {
    if (specifier["importKind"] === "type") return [];
    const local = identifierName(childNode(specifier, "local"));
    return local === undefined ? [] : [local];
  });
}

function moduleValueBindingNames(parsed: ParsedJavaScript): readonly string[] {
  const names: string[] = [];
  const directDeclarations = new Set<SyntaxNode>();
  for (const statement of nodeArray(parsed.program, "body")) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "ExportDefaultDeclaration"
        ? childNode(statement, "declaration")
        : statement;
    if (declaration === undefined) continue;
    directDeclarations.add(declaration);
    names.push(...valueDeclarationBindingNames(declaration));
  }
  for (const { node } of parsed.nodes) {
    if (
      node.type !== "VariableDeclaration" ||
      node["kind"] !== "var" ||
      node["declare"] === true ||
      directDeclarations.has(node) ||
      !hasProgramVarScope(node, parsed)
    ) {
      continue;
    }
    names.push(...declarationBindingNames(node));
  }
  return names;
}

function moduleValueBindingCount(
  parsed: ParsedJavaScript,
  target: string,
): number {
  return moduleValueBindingNames(parsed).filter((name) => name === target)
    .length;
}

function moduleBindingCount(parsed: ParsedJavaScript, target: string): number {
  return moduleBindingNames(parsed).filter((name) => name === target).length;
}

function hasExclusiveModuleBinding(
  parsed: ParsedJavaScript,
  target: string,
): boolean {
  return moduleBindingCount(parsed, target) === 1;
}

function assertBindingsAvailable(
  path: string,
  parsed: ParsedJavaScript,
  names: readonly string[],
  hint?: string,
): void {
  const existing = new Set(moduleBindingNames(parsed));
  if (names.some((name) => existing.has(name))) {
    throw new CliConflictError([path], hint);
  }
}

function directDefaultObjectConfig(
  path: string,
  parsed: ParsedJavaScript,
  calleeName: string,
): SyntaxNode {
  const exported = uniqueNode(
    path,
    parsed.nodes
      .filter(
        ({ node, parent }) =>
          node.type === "ExportDefaultDeclaration" &&
          parent?.type === "Program",
      )
      .map(({ node }) => node),
  );
  const call = unwrapExpression(childNode(exported, "declaration"));
  if (
    call?.type !== "CallExpression" ||
    identifierName(childNode(call, "callee")) !== calleeName
  ) {
    throw new CliConflictError([path]);
  }
  const args = callArguments(call);
  if (args.length !== 1 || args[0]?.type !== "ObjectExpression") {
    throw new CliConflictError([path]);
  }
  return args[0];
}

function staticPropertyKey(property: SyntaxNode): string | undefined {
  if (property.type !== "Property") return undefined;
  const key = childNode(property, "key");
  if (property["computed"] !== true) {
    return identifierName(key) ?? literalString(key);
  }
  return staticString(key);
}

function staticString(key: SyntaxNode | undefined): string | undefined {
  const literal = literalString(key);
  if (literal !== undefined) return literal;
  if (key?.type !== "TemplateLiteral") return undefined;
  if (nodeArray(key, "expressions").length > 0) return undefined;
  const quasis = nodeArray(key, "quasis");
  if (quasis.length !== 1) return undefined;
  const value = quasis[0]?.["value"];
  if (!isRecord(value)) return undefined;
  const cooked = value["cooked"];
  return typeof cooked === "string" ? cooked : undefined;
}

function targetConfigProperty(
  path: string,
  object: SyntaxNode,
  targetKey: string,
): SyntaxNode | undefined {
  let target: SyntaxNode | undefined;
  for (const property of nodeArray(object, "properties")) {
    if (property.type === "SpreadElement") throw new CliConflictError([path]);
    if (property.type !== "Property") throw new CliConflictError([path]);
    const key = staticPropertyKey(property);
    if (key === undefined) throw new CliConflictError([path]);
    if (key !== targetKey) continue;
    if (target !== undefined) throw new CliConflictError([path]);
    target = property;
  }
  return target;
}

function isLayoutChild(expression: SyntaxNode, fn: SyntaxNode): boolean {
  if (identifierName(expression) === "children") return true;
  const params = nodeArray(fn, "params");
  const receiver = params.length === 1 ? identifierName(params[0]) : undefined;
  return (
    receiver !== undefined &&
    expression.type === "MemberExpression" &&
    !expression["computed"] &&
    identifierName(childNode(expression, "object")) === receiver &&
    identifierName(childNode(expression, "property")) === "children"
  );
}

function isChildrenExpression(node: SyntaxNode, fn: SyntaxNode): boolean {
  const expression = childNode(node, "expression");
  return (
    node.type === "JSXExpressionContainer" &&
    expression !== undefined &&
    isLayoutChild(expression, fn)
  );
}

function containsNode(outer: SourceRange, node: SyntaxNode): boolean {
  return rangeContains(outer, node.start, node.end);
}

function isComponentPage(node: SyntaxNode): boolean {
  if (jsxElementName(node) !== "Component") return false;
  const opening = jsxOpeningElement(node);
  return (
    opening?.["selfClosing"] === true &&
    nodeArray(opening, "attributes").some(
      (attribute) =>
        attribute.type === "JSXSpreadAttribute" &&
        identifierName(childNode(attribute, "argument")) === "pageProps",
    )
  );
}

function nextTarget(
  path: string,
  parsed: ParsedJavaScript,
  layout: boolean,
): SourceRange {
  const fn = defaultExportFunction(path, parsed);
  const returned = jsxTree(path, directReturnArgument(path, parsed, fn));
  if (!usesModuleBinding(parsed, returned, "OpenCookieRoot"))
    throw new CliConflictError([path]);
  const candidates = parsed.nodes
    .filter(
      ({ node }) =>
        containsNode(returned, node) &&
        (layout ? isChildrenExpression(node, fn) : isComponentPage(node)),
    )
    .map(({ node }) => node);
  const child = uniqueNode(path, candidates);
  // Only JSX children establish an unconditional path to the rendered page.
  if (!isJsxDescendant(parsed, child, returned))
    throw new CliConflictError([path]);
  if (!layout) return returned;
  const body = uniqueNode(
    path,
    parsed.nodes
      .filter(
        ({ node }) =>
          containsNode(returned, node) && jsxElementName(node) === "body",
      )
      .map(({ node }) => node),
  );
  const opening = jsxOpeningElement(body);
  const closing = childNode(body, "closingElement");
  if (!opening || !closing || !containsNode(body, child))
    throw new CliConflictError([path]);
  return { start: opening.end, end: closing.start };
}

// Walk the scopes enclosing the use. Only var escapes its lexical block.
// Function bodies and parameter defaults have distinct variable environments.
function usesModuleBinding(
  tree: ParsedJavaScript,
  site: SyntaxNode,
  name: string,
): boolean {
  let child = site;
  for (
    let scope = tree.parentByNode.get(child);
    scope && scope !== tree.program;
    scope = tree.parentByNode.get(scope)
  ) {
    const binds = (node: SyntaxNode) =>
      valueDeclarationBindingNames(node).includes(name);
    const pattern = (key: string) =>
      bindingPatternNames(childNode(scope, key)).includes(name);
    if (FUNCTION_NODE_TYPES.has(scope.type)) {
      if (
        pattern("id") ||
        nodeArray(scope, "params").some((param) =>
          bindingPatternNames(param).includes(name),
        )
      )
        return false;
      if (
        scope["body"] === child &&
        tree.nodes.some(
          ({ node }) =>
            node.type === "VariableDeclaration" &&
            node["kind"] === "var" &&
            nearestFunction(node, tree) === scope &&
            binds(node),
        )
      )
        return false;
    }
    if (scope.type === "BlockStatement" && nodeArray(scope, "body").some(binds))
      return false;
    if (
      scope.type === "SwitchStatement" &&
      child.type === "SwitchCase" &&
      nodeArray(scope, "cases").some((item) =>
        nodeArray(item, "consequent").some(binds),
      )
    )
      return false;
    if (scope.type === "CatchClause" && pattern("param")) return false;
    if (
      (scope.type === "ClassExpression" || scope.type === "ClassDeclaration") &&
      pattern("id")
    )
      return false;
    if (
      scope.type.startsWith("For") &&
      binds(childNode(scope, "left") ?? childNode(scope, "init") ?? scope)
    )
      return false;
    if (scope.type.startsWith("TS") && !EXPRESSION_WRAPPERS.has(scope.type))
      return false;
    child = scope;
  }
  return true;
}

function isInitializeCall(node: SyntaxNode | undefined): boolean {
  if (node?.type !== "UnaryExpression" || node["operator"] !== "void")
    return false;
  const call = unwrapExpression(childNode(node, "argument"));
  return (
    call?.type === "CallExpression" &&
    identifierName(childNode(call, "callee")) === "initializeOpenCookie" &&
    callArguments(call).length === 0
  );
}

function isVueWired(path: string, parsed: ParsedJavaScript): boolean {
  const { create, statement } = rootCall(path, parsed, true);
  const plugins = parsed.nodes.filter(
    ({ node }) =>
      methodReceiver(node, "use") === create &&
      identifierName(callArguments(node)[0]) === "openCookiePlugin",
  );
  const calls = parsed.nodes.filter(
    ({ node }) =>
      node.type === "ExpressionStatement" &&
      isInitializeCall(childNode(node, "expression")),
  );
  const init = calls[0]?.node;
  return (
    plugins.length === 1 &&
    calls.length === 1 &&
    init !== undefined &&
    init.start >= statement.end &&
    parsed.parentByNode.get(init) === parsed.parentByNode.get(statement)
  );
}

function vueEntry(
  path: string,
  parsed: ParsedJavaScript,
  content: string,
): string {
  const { create, statement } = rootCall(path, parsed, true);
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const indent =
    /^[\t ]*/u.exec(
      content.slice(content.lastIndexOf("\n", statement.start) + 1),
    )?.[0] ?? "";
  const mounted = spliceNode(
    content,
    { start: statement.end, end: statement.end },
    eol + indent + "void initializeOpenCookie();",
  );
  return spliceNode(
    mounted,
    { start: create.end, end: create.end },
    ".use(openCookiePlugin)",
  );
}

interface MarkupOffsetRange {
  readonly endOffset: number;
  readonly startOffset: number;
}

interface MarkupLocation extends MarkupOffsetRange {
  readonly endTag?: MarkupOffsetRange;
  readonly startTag?: MarkupOffsetRange;
}

interface MarkupAttribute {
  readonly name: string;
  readonly value: string;
}

interface MarkupNode {
  readonly attrs?: readonly MarkupAttribute[];
  readonly childNodes?: readonly MarkupNode[];
  readonly data?: string;
  readonly nodeName: string;
  readonly sourceCodeLocation?: MarkupLocation | null;
  readonly tagName?: string;
  readonly value?: string;
}

interface MarkupVisit {
  readonly ancestors: readonly MarkupNode[];
  readonly node: MarkupNode;
}

function parseMarkup(content: string, fragment: boolean): MarkupNode {
  const parsed: unknown = fragment
    ? parseFragment(content, { sourceCodeLocationInfo: true })
    : parse(content, { sourceCodeLocationInfo: true });
  return parsed as MarkupNode;
}

function markupVisits(root: MarkupNode): readonly MarkupVisit[] {
  const visits: MarkupVisit[] = [];
  const pending: MarkupVisit[] = [{ ancestors: [], node: root }];
  while (pending.length > 0) {
    const visit = pending.pop();
    if (visit === undefined) continue;
    visits.push(visit);
    const ancestors = [...visit.ancestors, visit.node];
    const children = visit.node.childNodes ?? [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== undefined) pending.push({ ancestors, node: child });
    }
  }
  return visits;
}

function markupAttributes(node: MarkupNode): ReadonlyMap<string, string> {
  return new Map((node.attrs ?? []).map(({ name, value }) => [name, value]));
}

type SvelteMarkupTagKind =
  | "attribute-expression"
  | "block-close"
  | "block-open"
  | "branch"
  | "const"
  | "expression"
  | "render";

interface SvelteMarkupTag extends SourceRange {
  readonly bindings?: readonly string[];
  readonly kind: SvelteMarkupTagKind;
  readonly name?: string;
  readonly source: string;
}

const SVELTE_RENDER_TOKEN = "{@render children()}";

function parsedSvelteJavaScript(source: string): SyntaxNode | undefined {
  const parsed = parseSync("opencookie-svelte-expression.ts", source, {
    lang: "ts",
    range: false,
    sourceType: "module",
  });
  return parsed.errors.length === 0 && isSyntaxNode(parsed.program)
    ? parsed.program
    : undefined;
}

function parsesSvelteJavaScript(source: string): boolean {
  return parsedSvelteJavaScript(source) !== undefined;
}

function parsesSvelteExpression(source: string): boolean {
  return parsesSvelteJavaScript(`const __opencookie = (${source});`);
}

function parsesSvelteBindings(source: string): boolean {
  return svelteBindingList(source) !== undefined;
}

function svelteBindingList(source: string): readonly string[] | undefined {
  const program = parsedSvelteJavaScript(`function __opencookie(${source}) {}`);
  const declaration =
    program === undefined ? undefined : nodeArray(program, "body")[0];
  return declaration?.type === "FunctionDeclaration"
    ? nodeArray(declaration, "params").flatMap(bindingPatternNames)
    : undefined;
}

function svelteAliasedExpressionBindingNames(
  node: SyntaxNode | undefined,
): readonly string[] {
  const expression = unwrapExpression(node);
  if (expression === undefined) return [];
  const direct = bindingPatternNames(expression);
  if (direct.length > 0) return direct;
  if (expression.type === "ObjectExpression") {
    return nodeArray(expression, "properties").flatMap((property) =>
      property.type === "Property"
        ? svelteAliasedExpressionBindingNames(childNode(property, "value"))
        : svelteAliasedExpressionBindingNames(childNode(property, "argument")),
    );
  }
  if (expression.type === "ArrayExpression") {
    return nodeArray(expression, "elements").flatMap(
      svelteAliasedExpressionBindingNames,
    );
  }
  if (expression.type === "AssignmentExpression") {
    return svelteAliasedExpressionBindingNames(childNode(expression, "left"));
  }
  if (expression.type === "SpreadElement") {
    return svelteAliasedExpressionBindingNames(
      childNode(expression, "argument"),
    );
  }
  return [];
}

function svelteAliasedBindingNames(
  source: string,
): readonly string[] | undefined {
  const direct = svelteBindingList(source);
  if (direct !== undefined) return direct;
  const program = parsedSvelteJavaScript(`const __opencookie = (${source});`);
  const declaration =
    program === undefined ? undefined : nodeArray(program, "body")[0];
  const declarator =
    declaration?.type === "VariableDeclaration"
      ? nodeArray(declaration, "declarations")[0]
      : undefined;
  return declarator === undefined
    ? undefined
    : svelteAliasedExpressionBindingNames(childNode(declarator, "init"));
}

function svelteSnippetBindingNames(
  source: string,
): readonly string[] | undefined {
  const program = parsedSvelteJavaScript(`function ${source} {}`);
  const declaration =
    program === undefined ? undefined : nodeArray(program, "body")[0];
  if (declaration?.type !== "FunctionDeclaration") return undefined;
  return [
    ...bindingPatternNames(childNode(declaration, "id")),
    ...nodeArray(declaration, "params").flatMap(bindingPatternNames),
  ];
}

function svelteConstBindingNames(
  source: string,
): readonly string[] | undefined {
  const program = parsedSvelteJavaScript(`const ${source};`);
  const declaration =
    program === undefined ? undefined : nodeArray(program, "body")[0];
  return declaration?.type === "VariableDeclaration"
    ? declarationBindingNames(declaration)
    : undefined;
}

function svelteEachClauseBindingNames(
  source: string,
): readonly string[] | undefined {
  for (const match of source.matchAll(/\bas\b/gu)) {
    const collection = source.slice(0, match.index);
    const bindingAndKey = source.slice(match.index + match[0].length).trim();
    if (!parsesSvelteExpression(collection)) continue;
    const directBindings = svelteBindingList(bindingAndKey);
    if (directBindings !== undefined) return directBindings;
    if (!bindingAndKey.endsWith(")")) continue;
    for (let index = 0; index < bindingAndKey.length; index += 1) {
      if (bindingAndKey[index] !== "(") continue;
      const bindings = bindingAndKey.slice(0, index).trim();
      const key = bindingAndKey.slice(index + 1, -1);
      const bindingNames = svelteBindingList(bindings);
      if (bindingNames !== undefined && parsesSvelteExpression(key)) {
        return bindingNames;
      }
    }
  }
  return undefined;
}

function parsesSvelteEachClause(source: string): boolean {
  return svelteEachClauseBindingNames(source) !== undefined;
}

function svelteAwaitClauseBindingNames(
  source: string,
): readonly string[] | undefined {
  for (const match of source.matchAll(/\b(?:catch|then)\b/gu)) {
    const promise = source.slice(0, match.index);
    const binding = source.slice(match.index + match[0].length);
    const bindingNames = svelteBindingList(binding);
    if (parsesSvelteExpression(promise) && bindingNames !== undefined) {
      return bindingNames;
    }
  }
  return parsesSvelteExpression(source) ? [] : undefined;
}

function parsesSvelteAwaitClause(source: string): boolean {
  return svelteAwaitClauseBindingNames(source) !== undefined;
}

function parsedSvelteTagEnd(
  source: string,
  contentStart: number,
  validate: (body: string) => boolean,
): number | undefined {
  let candidate = source.indexOf("}", contentStart);
  while (candidate >= 0) {
    if (validate(source.slice(contentStart, candidate))) return candidate + 1;
    candidate = source.indexOf("}", candidate + 1);
  }
  return undefined;
}

function parseSvelteMarkupTagAt(
  path: string,
  source: string,
  openingBrace: number,
): SvelteMarkupTag {
  if (source.startsWith(SVELTE_RENDER_TOKEN, openingBrace)) {
    return {
      end: openingBrace + SVELTE_RENDER_TOKEN.length,
      kind: "render",
      source: SVELTE_RENDER_TOKEN,
      start: openingBrace,
    };
  }
  const rest = source.slice(openingBrace);
  const blockOpen = /^\{#(await|each|if|key|snippet)\b/u.exec(rest);
  const blockClose = /^\{\/(await|each|if|key|snippet)\b/u.exec(rest);
  const branch = /^\{:(catch|else|then)\b/u.exec(rest);
  const constant = /^\{@const\b/u.exec(rest);
  const directive = /^\{@(attach|debug|html|render)\b/u.exec(rest);
  const closingBrace = source.indexOf("}", openingBrace + 2);
  const contentStart =
    openingBrace +
    (blockOpen?.[0].length ??
      blockClose?.[0].length ??
      branch?.[0].length ??
      constant?.[0].length ??
      directive?.[0].length ??
      1);
  const tagEnd =
    blockClose !== null
      ? closingBrace < 0 ||
        source.slice(contentStart, closingBrace).trim().length > 0
        ? undefined
        : closingBrace + 1
      : parsedSvelteTagEnd(source, contentStart, (body) => {
          if (blockOpen?.[1] === "each") {
            return parsesSvelteEachClause(body);
          }
          if (blockOpen?.[1] === "await") {
            return parsesSvelteAwaitClause(body);
          }
          if (blockOpen?.[1] === "snippet") {
            return parsesSvelteJavaScript(`function ${body} {}`);
          }
          if (blockOpen !== null) return parsesSvelteExpression(body);
          if (branch?.[1] === "else") {
            const trimmed = body.trim();
            return (
              trimmed.length === 0 ||
              (/^if\b/u.test(trimmed) &&
                parsesSvelteExpression(trimmed.slice(2)))
            );
          }
          if (branch !== null) return parsesSvelteBindings(body);
          if (constant !== null) {
            return parsesSvelteJavaScript(`const ${body};`);
          }
          if (directive !== null) {
            return (
              (directive[1] === "debug" && body.trim().length === 0) ||
              parsesSvelteExpression(body)
            );
          }
          return parsesSvelteExpression(body);
        });
  if (tagEnd === undefined) throw new CliConflictError([path]);
  const tagSource = source.slice(openingBrace, tagEnd);
  const tagBody = source.slice(contentStart, tagEnd - 1);
  const bindings =
    blockOpen?.[1] === "each"
      ? svelteEachClauseBindingNames(tagBody)
      : blockOpen?.[1] === "await"
        ? svelteAwaitClauseBindingNames(tagBody)
        : blockOpen?.[1] === "snippet"
          ? svelteSnippetBindingNames(tagBody)
          : branch?.[1] === "then" || branch?.[1] === "catch"
            ? svelteBindingList(tagBody)
            : constant !== null
              ? svelteConstBindingNames(tagBody)
              : [];
  if (blockOpen !== null) {
    return {
      bindings: bindings ?? [],
      end: tagEnd,
      kind: "block-open",
      name: blockOpen[1] ?? "",
      source: tagSource,
      start: openingBrace,
    };
  }
  if (blockClose !== null) {
    return {
      end: tagEnd,
      kind: "block-close",
      name: blockClose[1] ?? "",
      source: tagSource,
      start: openingBrace,
    };
  }
  if (branch !== null) {
    return {
      bindings: bindings ?? [],
      end: tagEnd,
      kind: "branch",
      name: branch[1] ?? "",
      source: tagSource,
      start: openingBrace,
    };
  }
  if (constant !== null) {
    return {
      bindings: bindings ?? [],
      end: tagEnd,
      kind: "const",
      source: tagSource,
      start: openingBrace,
    };
  }
  return {
    end: tagEnd,
    kind: "expression",
    source: tagSource,
    start: openingBrace,
  };
}

function parsedSvelteAttributeEnd(
  source: string,
  openingBrace: number,
): number | undefined {
  return parsedSvelteTagEnd(source, openingBrace + 1, (body) => {
    const trimmed = body.trim();
    return trimmed.startsWith("...")
      ? parsesSvelteExpression(trimmed.slice(3))
      : parsesSvelteExpression(body);
  });
}

function svelteAttributeNameBefore(
  source: string,
  openingAngle: number,
  openingBrace: number,
): string | undefined {
  return /(?:^|\s)([^\s=/>]+)\s*=\s*(?:["'])?$/u.exec(
    source.slice(openingAngle + 1, openingBrace),
  )?.[1];
}

function svelteMarkupElementEnd(
  path: string,
  source: string,
  openingAngle: number,
): {
  readonly end: number;
  readonly expressions: readonly SvelteMarkupTag[];
} {
  const expressions: SvelteMarkupTag[] = [];
  let cursor = openingAngle + 1;
  let quote: '"' | "'" | undefined;
  while (cursor < source.length) {
    const character = source[cursor];
    if (quote !== undefined) {
      if (character === "{") {
        const expressionEnd = parsedSvelteAttributeEnd(source, cursor);
        if (expressionEnd !== undefined) {
          const attributeName = svelteAttributeNameBefore(
            source,
            openingAngle,
            cursor,
          );
          const expressionSource = source.slice(cursor, expressionEnd);
          expressions.push({
            bindings: attributeName?.toLowerCase().startsWith("let:")
              ? (svelteAliasedBindingNames(expressionSource.slice(1, -1)) ?? [])
              : [],
            end: expressionEnd,
            kind: "attribute-expression",
            source: expressionSource,
            start: cursor,
          });
          cursor = expressionEnd;
          continue;
        }
      }
      if (character === quote) quote = undefined;
      cursor += 1;
      continue;
    }
    if (character === "{") {
      const expressionEnd = parsedSvelteAttributeEnd(source, cursor);
      if (expressionEnd === undefined) throw new CliConflictError([path]);
      const attributeName = svelteAttributeNameBefore(
        source,
        openingAngle,
        cursor,
      );
      const expressionSource = source.slice(cursor, expressionEnd);
      expressions.push({
        bindings: attributeName?.toLowerCase().startsWith("let:")
          ? (svelteAliasedBindingNames(expressionSource.slice(1, -1)) ?? [])
          : [],
        end: expressionEnd,
        kind: "attribute-expression",
        source: expressionSource,
        start: cursor,
      });
      cursor = expressionEnd;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      cursor += 1;
      continue;
    }
    if (character === ">") {
      return { end: cursor + 1, expressions };
    }
    cursor += 1;
  }
  throw new CliConflictError([path]);
}

function rawSvelteElementEnd(
  path: string,
  source: string,
  start: number,
  tagName: "script" | "style",
): number {
  const match = new RegExp(`</${tagName}\\s*>`, "giu").exec(
    source.slice(start),
  );
  if (match?.index === undefined) throw new CliConflictError([path]);
  return start + match.index + match[0].length;
}

function scanSvelteMarkupSource(
  path: string,
  source: string,
): readonly SvelteMarkupTag[] {
  const tags: SvelteMarkupTag[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    const openingBrace = source.indexOf("{", cursor);
    const openingAngle = source.indexOf("<", cursor);
    if (openingBrace < 0 && openingAngle < 0) break;
    if (
      openingBrace >= 0 &&
      (openingAngle < 0 || openingBrace < openingAngle)
    ) {
      const tag = parseSvelteMarkupTagAt(path, source, openingBrace);
      tags.push(tag);
      cursor = tag.end;
      continue;
    }
    if (source.startsWith("<!--", openingAngle)) {
      const end = source.indexOf("-->", openingAngle + 4);
      if (end < 0) throw new CliConflictError([path]);
      cursor = end + 3;
      continue;
    }
    const tagMatch = /^<\s*(\/?)\s*([A-Za-z][^\s/>]*)/u.exec(
      source.slice(openingAngle),
    );
    if (tagMatch === null) {
      cursor = openingAngle + 1;
      continue;
    }
    const element = svelteMarkupElementEnd(path, source, openingAngle);
    tags.push(...element.expressions);
    const tagEnd = element.end;
    const tagName = tagMatch[2]?.toLowerCase();
    if (tagMatch[1] === "" && (tagName === "script" || tagName === "style")) {
      cursor = rawSvelteElementEnd(path, source, tagEnd, tagName);
      continue;
    }
    cursor = tagEnd;
  }
  return tags;
}

function topLevelSvelteScripts(
  path: string,
  content: string,
  root: MarkupNode,
): readonly MarkupNode[] {
  const tags = svelteMarkupTags(path, content);
  return (root.childNodes ?? []).filter((node) => {
    const location = node.sourceCodeLocation;
    return (
      node.tagName === "script" &&
      location !== undefined &&
      location !== null &&
      !tags.some((tag) =>
        rangeContains(tag, location.startOffset, location.startOffset),
      ) &&
      hasZeroSvelteBlockDepthAt(path, tags, location.startOffset)
    );
  });
}

function topLevelInstanceScript(
  path: string,
  content: string,
  root: MarkupNode,
): MarkupNode {
  const scripts = topLevelSvelteScripts(path, content, root).filter((node) => {
    const attributes = markupAttributes(node);
    return !attributes.has("module") && attributes.get("context") !== "module";
  });
  if (scripts.length !== 1) throw new CliConflictError([path]);
  const script = scripts[0] as MarkupNode;
  if (script.sourceCodeLocation?.startTag === undefined) {
    throw new CliConflictError([path]);
  }
  return script;
}

function svelteScriptContent(
  path: string,
  content: string,
  script: MarkupNode,
): {
  readonly parsed: ParsedJavaScript;
  readonly range: SourceRange;
} {
  const text = (script.childNodes ?? []).find(
    (node) => node.nodeName === "#text",
  );
  const location = text?.sourceCodeLocation;
  if (location === undefined || location === null) {
    throw new CliConflictError([path]);
  }
  return {
    parsed: parseJavaScript(
      `${path}.ts`,
      content.slice(location.startOffset, location.endOffset),
      "ts",
    ),
    range: {
      end: location.endOffset,
      start: location.startOffset,
    },
  };
}

function svelteRenderRanges(
  path: string,
  content: string,
): readonly SourceRange[] {
  return svelteMarkupTags(path, content)
    .filter(({ kind }) => kind === "render")
    .map(({ end, start }) => ({ end, start }));
}

function svelteTagBindsIdentifier(
  tag: SvelteMarkupTag,
  target: string,
): boolean {
  return tag.bindings?.includes(target) === true;
}

function svelteMarkupTags(
  path: string,
  content: string,
): readonly SvelteMarkupTag[] {
  const tags = scanSvelteMarkupSource(path, content);
  const stack: string[] = [];
  for (const tag of tags) {
    if (tag.kind === "block-open" && tag.name !== undefined) {
      stack.push(tag.name);
    } else if (tag.kind === "block-close") {
      if (stack.pop() !== tag.name) throw new CliConflictError([path]);
    }
  }
  if (stack.length > 0) throw new CliConflictError([path]);
  return tags;
}

function parseSvelteMarkup(path: string, content: string): MarkupNode {
  const tags = svelteMarkupTags(path, content);
  let cursor = 0;
  let masked = "";
  for (const tag of tags) {
    masked += content.slice(cursor, tag.start);
    masked += content.slice(tag.start, tag.end).replaceAll(/[^\r\n]/g, " ");
    cursor = tag.end;
  }
  masked += content.slice(cursor);
  return parseMarkup(masked, true);
}

function hasZeroSvelteBlockDepthAt(
  path: string,
  tags: readonly SvelteMarkupTag[],
  offset: number,
): boolean {
  const stack: string[] = [];
  for (const tag of tags) {
    if (tag.start >= offset) break;
    if (tag.kind === "block-open" && tag.name !== undefined) {
      stack.push(tag.name);
    } else if (tag.kind === "block-close") {
      if (stack.pop() !== tag.name) throw new CliConflictError([path]);
    }
  }
  return stack.length === 0;
}

function hasSvelteTemplateBinding(
  path: string,
  content: string,
  root: MarkupNode,
  target: string,
): boolean {
  const tags = svelteMarkupTags(path, content);
  if (tags.some((tag) => svelteTagBindsIdentifier(tag, target))) return true;
  const slotBinding = `let:${target}`.toLowerCase();
  return markupVisits(root).some(({ node }) => {
    const location = node.sourceCodeLocation;
    return (
      location !== undefined &&
      location !== null &&
      !tags.some((tag) =>
        rangeContains(tag, location.startOffset, location.startOffset),
      ) &&
      (node.attrs ?? []).some(({ name }) => {
        const normalizedName = name.toLowerCase();
        return normalizedName === slotBinding;
      })
    );
  });
}

const CDN_BOOTSTRAP_SOURCE =
  /^https:\/\/cdn\.jsdelivr\.net\/npm\/@opencookie-dev\/vanilla@(\d+\.\d+\.\d+)\/dist\/auto\.iife\.js$/u;

/** The types a browser runs as a classic script, as the HTML standard lists them. */
const CLASSIC_SCRIPT_TYPE =
  /^(?:|\s*(?:(?:application|text)\/(?:x-)?(?:ecma|java)script|text\/(?:javascript1\.[0-5]|jscript|livescript))\s*)$/iu;

/** A bootstrap script of any release. Its `data-oc-*` settings belong to the site. */
function isStarter(node: MarkupNode) {
  if (node.tagName !== "script") return false;
  const attrs = markupAttributes(node);
  return (
    attrs.get("type") === "text/plain" &&
    attrs.has("data-src") &&
    attrs.has("data-oc-resource") &&
    attrs.has("data-oc-category")
  );
}

function isPlainLoader(node: MarkupNode, assets: PlainHtmlAssets): boolean {
  if (node.tagName !== "script") return false;
  const attributes = markupAttributes(node);
  const source = attributes.get("src") ?? "";
  return (
    attributes.get("defer") === "" &&
    // The loader finds its settings only as a classic script.
    CLASSIC_SCRIPT_TYPE.test(attributes.get("type") ?? "") &&
    (assets.selfHosted
      ? source !== "" && assetPath(source) === assetPath(assets.bootstrapSource)
      : CDN_BOOTSTRAP_SOURCE.test(source)) &&
    attributes.get("crossorigin") === "anonymous" &&
    ["policy-version", "storage-key", "purpose-id"].every((name) =>
      Boolean(attributes.get(`data-oc-${name}`)),
    )
  );
}

/**
 * The checksums a loader may carry: the published one first, then the one of
 * this build, which `init` writes. Empty for a release this version does not
 * know.
 */
function loaderChecksums(
  source: string,
  assets: PlainHtmlAssets,
): readonly string[] {
  const version = CDN_BOOTSTRAP_SOURCE.exec(source)?.[1] ?? "";
  const published = PUBLISHED_LOADERS[version];
  return [
    ...(published === undefined ? [] : [published]),
    ...(source === assets.bootstrapSource && !assets.selfHosted
      ? [assets.bootstrapIntegrity]
      : []),
  ];
}

/** A loader with the checksum of its release. */
function isPlainBootstrapScript(
  node: MarkupNode,
  assets: PlainHtmlAssets,
): boolean {
  if (!isPlainLoader(node, assets)) return false;
  const attributes = markupAttributes(node);
  if (assets.selfHosted) return true;
  const integrity = attributes.get("integrity") ?? "";
  const known = loaderChecksums(attributes.get("src") ?? "", assets);
  return known.length === 0
    ? /^sha384-[A-Za-z\d+/]{64}$/u.test(integrity)
    : known.includes(integrity);
}

/** Whether init's own block holds one loader. A wrong checksum is named. */
function isPlainLoaderBlock(
  path: string,
  block: string,
  assets: PlainHtmlAssets,
): boolean {
  const nodes = markupVisits(parseMarkup(block, false)).map(({ node }) => node);
  const loaders = nodes.filter((node) => isPlainLoader(node, assets));
  const wrong = loaders.find((node) => !isPlainBootstrapScript(node, assets));
  if (wrong !== undefined) {
    const source = markupAttributes(wrong).get("src") ?? "";
    const [checksum] = loaderChecksums(source, assets);
    throw new CliConflictError(
      [path],
      checksum &&
        `The integrity of the OpenCookie script is not the one of ${source}. Set it to ${checksum}.`,
    );
  }
  if (loaders.length !== 1 || !nodes.some(isStarter)) {
    throw new CliConflictError(
      [path],
      `Restore ${loaders.length !== 1 ? "exactly one loader" : "the starter resource script"} between the markers from .opencookie/snippet.html, then run init again.`,
    );
  }
  return true;
}

/** Whether a script is a drop-in loader the site added itself. */
function isOwnLoader(node: MarkupNode): boolean {
  if (node.tagName !== "script") return false;
  const attributes = markupAttributes(node);
  return (
    /(?:^|\/)auto\.iife\.js(?:[?#]|$)/u.test(attributes.get("src") ?? "") &&
    [...attributes.keys()].some((name) => name.startsWith("data-oc-"))
  );
}

function isPlainHtmlWired(content: string, assets: PlainHtmlAssets): boolean {
  const root = parseMarkup(content, false);
  const body = markupVisits(root).filter(({ node }) => node.tagName === "body");
  if (
    body.length !== 1 ||
    body[0]?.node.sourceCodeLocation?.endTag === undefined
  ) {
    return false;
  }
  const children = body[0].node.childNodes ?? [];
  return (
    children.filter((node) => isPlainBootstrapScript(node, assets)).length === 1
  );
}

function hasSvelteProviderImport(
  path: string,
  content: string,
  scripts: readonly MarkupNode[],
  instanceScript: MarkupNode,
  specifier: string,
): boolean {
  const instance = svelteScriptContent(path, content, instanceScript).parsed;
  if (!(
    hasDefaultImport(instance, specifier, "OpenCookieProvider") &&
    hasExclusiveModuleBinding(instance, "OpenCookieProvider")
  )) {
    return false;
  }
  return scripts.every((script) => {
    if (script === instanceScript) return true;
    const parsed = svelteScriptContent(path, content, script).parsed;
    return moduleValueBindingCount(parsed, "OpenCookieProvider") === 0;
  });
}

function hasExactSvelteProvider(
  path: string,
  content: string,
  root: MarkupNode,
): boolean {
  const tags = svelteMarkupTags(path, content);
  const providers = markupVisits(root)
    .map(({ node }) => node)
    .filter(
      (node) =>
        node.tagName === "opencookieprovider" &&
        node.sourceCodeLocation !== undefined &&
        node.sourceCodeLocation !== null &&
        !tags.some((tag) =>
          rangeContains(
            tag,
            node.sourceCodeLocation?.startOffset ?? -1,
            node.sourceCodeLocation?.startOffset ?? -1,
          ),
        ) &&
        hasZeroSvelteBlockDepthAt(
          path,
          tags,
          node.sourceCodeLocation.startOffset,
        ),
    );
  if (providers.length !== 1) return false;
  const location = providers[0]?.sourceCodeLocation;
  if (location?.startTag === undefined || location.endTag === undefined) {
    return false;
  }
  return (
    content.slice(
      location.startTag.startOffset,
      location.startTag.endOffset,
    ) === "<OpenCookieProvider>" &&
    content.slice(location.endTag.startOffset, location.endTag.endOffset) ===
      "</OpenCookieProvider>" &&
    content
      .slice(location.startTag.endOffset, location.endTag.startOffset)
      .trim() === SVELTE_RENDER_TOKEN
  );
}

function assertSvelteBindingsAvailable(
  path: string,
  content: string,
  scripts: readonly MarkupNode[],
  instanceScript: MarkupNode,
  names: readonly string[],
): void {
  for (const script of scripts) {
    const parsed = svelteScriptContent(path, content, script).parsed;
    const existing = new Set(
      script === instanceScript
        ? moduleBindingNames(parsed)
        : moduleValueBindingNames(parsed),
    );
    if (names.some((name) => existing.has(name))) {
      throw new CliConflictError([path]);
    }
  }
}

function isSvelteWired(
  path: string,
  content: string,
  specifier: string,
): boolean {
  const root = parseSvelteMarkup(path, content);
  const scripts = topLevelSvelteScripts(path, content, root);
  const script = topLevelInstanceScript(path, content, root);
  if (hasSvelteTemplateBinding(path, content, root, "OpenCookieProvider")) {
    return false;
  }
  return (
    hasSvelteProviderImport(path, content, scripts, script, specifier) &&
    hasExactSvelteProvider(path, content, root) &&
    svelteRenderRanges(path, content).length === 1
  );
}

interface SourceMarker extends SourceRange {
  readonly closing: boolean;
  readonly label: string;
}

function sourceMarker(
  path: string,
  value: string,
  range: SourceRange,
): SourceMarker | undefined {
  const trimmed = value.trim();
  if (!/^\/?opencookie:init/u.test(trimmed)) return undefined;
  const match = /^(\/?)opencookie:init(?::([a-z-]+))?$/u.exec(trimmed);
  if (match === null) throw new CliConflictError([path]);
  return {
    closing: match[1] === "/",
    end: range.end,
    label: match[2] ?? "",
    start: range.start,
  };
}

function javascriptSourceMarkers(
  path: string,
  content: string,
  offset = 0,
  language: "ts" | "tsx" = path.endsWith(".ts") ? "ts" : "tsx",
): readonly SourceMarker[] {
  const parsed = parseJavaScript(path, content, language);
  return parsed.comments.flatMap((comment) => {
    const marker = sourceMarker(path, comment.value, {
      end: offset + comment.end,
      start: offset + comment.start,
    });
    return marker === undefined ? [] : [marker];
  });
}

function markupCommentMarkers(
  path: string,
  root: MarkupNode,
): readonly SourceMarker[] {
  return markupVisits(root).flatMap(({ node }) => {
    const location = node.sourceCodeLocation;
    if (
      node.nodeName !== "#comment" ||
      typeof node.data !== "string" ||
      location === undefined ||
      location === null
    ) {
      return [];
    }
    const marker = sourceMarker(path, node.data, {
      end: location.endOffset,
      start: location.startOffset,
    });
    return marker === undefined ? [] : [marker];
  });
}

function sourceMarkers(path: string, content: string): readonly SourceMarker[] {
  if (path.endsWith(".html")) {
    return [...markupCommentMarkers(path, parseMarkup(content, false))].sort(
      (left, right) => left.start - right.start,
    );
  }
  if (path.endsWith(".svelte")) {
    const root = parseSvelteMarkup(path, content);
    const scriptMarkers = topLevelSvelteScripts(path, content, root).flatMap(
      (node) => {
        return (node.childNodes ?? []).flatMap((child) => {
          const location = child.sourceCodeLocation;
          if (
            child.nodeName !== "#text" ||
            location === undefined ||
            location === null
          ) {
            return [];
          }
          return javascriptSourceMarkers(
            `${path}.ts`,
            content.slice(location.startOffset, location.endOffset),
            location.startOffset,
            "ts",
          );
        });
      },
    );
    return [...markupCommentMarkers(path, root), ...scriptMarkers].sort(
      (left, right) => left.start - right.start,
    );
  }
  return javascriptSourceMarkers(path, content);
}

async function findExistingPath(
  fileSystem: FileSystemPort,
  candidates: readonly string[],
): Promise<string | undefined> {
  const found: string[] = [];
  for (const candidate of candidates) {
    if (await fileSystem.exists(candidate)) found.push(candidate);
  }
  if (found.length > 1) throw new CliConflictError(found);
  return found[0];
}

function prependJavaScriptIntegration(
  parsed: ParsedJavaScript,
  content: string,
  importLine: string,
): string {
  const initialIndex =
    /^\uFEFF?(?:#![^\r\n]*\r?\n)?/u.exec(content)?.[0].length ?? 0;
  // The next statement starts after the whole prologue and its trailing trivia.
  const body = nodeArray(parsed.program, "body");
  let index = 0;
  while (typeof body[index]?.["directive"] === "string") index++;
  const insertionIndex =
    index === 0 ? initialIndex : (body[index]?.start ?? content.length);
  const lineBreak = content.includes("\r\n") ? "\r\n" : "\n";
  const marker = `// opencookie:init:import${lineBreak}${importLine}${lineBreak}// /opencookie:init:import${lineBreak}`;
  return `${content.slice(0, insertionIndex)}${marker}${content.slice(insertionIndex)}`;
}

type EntryFramework = "react-vite" | "vue-vite" | "next-app" | "next-pages";

const entryImports = {
  "react-vite": "./opencookie.js",
  "vue-vite": "./opencookie.js",
  "next-app": "./opencookie-provider",
  "next-pages": "../opencookie-provider",
} as const;

const entryInstructions = {
  "react-vite":
    "In the root's render(...) call, put the JSX inside <OpenCookieRoot>...</OpenCookieRoot>. For example, root.render(<OpenCookieRoot><App /></OpenCookieRoot>).",
  "vue-vite":
    "Chain .use(openCookiePlugin) on createApp(...) before the other plugins. Put void initializeOpenCookie(); immediately after .mount(...). If mounting in a callback, put both statements inside its braces.",
  "next-app":
    "Inside <body> in the default layout, wrap the content including {children} or {props.children} in <OpenCookieRoot>...</OpenCookieRoot>.",
  "next-pages":
    "In _app, put the returned page inside <OpenCookieRoot>...</OpenCookieRoot>. For a layout function use return <OpenCookieRoot>{getLayout(<Component {...pageProps} />)}</OpenCookieRoot>.",
} as const;

function entryHint(
  path: string,
  framework: EntryFramework,
  line: string,
): string {
  return `In ${path}, add this import once: ${line} ${entryInstructions[framework]} Resolve any name conflicts or syntax errors, then run init again.`;
}

// Discard names that describe syntax rather than referring to a value.
function valueReference(
  tree: ParsedJavaScript,
  node: SyntaxNode,
  parent: SyntaxNode,
  name: string,
): boolean {
  if (jsxName(node) === name) {
    if (
      !(parent.type === "JSXOpeningElement" && !/^[a-z]/u.test(name)) &&
      !(parent.type === "JSXMemberExpression" && parent["object"] === node)
    )
      return false;
  } else {
    if (identifierName(node) !== name || parent.type.startsWith("Import"))
      return false;
    if (
      !parent["computed"] &&
      (parent["key"] === node || parent["property"] === node)
    )
      return false;
    if (
      parent["id"] === node ||
      parent["param"] === node ||
      parent["label"] === node ||
      (parent["params"] instanceof Array && parent["params"].includes(node))
    )
      return false;
    if (parent.type === "AssignmentPattern" && parent["left"] === node)
      return false;
    if (
      parent.type === "ObjectPattern" ||
      parent.type === "ArrayPattern" ||
      parent.type === "RestElement" ||
      parent.type === "ExportSpecifier" ||
      parent.type === "MetaProperty"
    )
      return false;
  }
  return usesModuleBinding(tree, node, name);
}

// A hand edit only needs a value import and a reference outside its declaration.
// The browser check belongs to the site owner, even when the import still has its marker.
function usesIntegration(
  tree: ParsedJavaScript,
  source: string,
  required: string,
): boolean {
  return nodeArray(tree.program, "body").some((statement) => {
    if (
      statement.type !== "ImportDeclaration" ||
      statement["importKind"] === "type" ||
      literalString(childNode(statement, "source")) !== source
    )
      return false;
    return nodeArray(statement, "specifiers").some((specifier) => {
      const local = identifierName(childNode(specifier, "local"));
      return (
        specifier.type === "ImportSpecifier" &&
        specifier["importKind"] !== "type" &&
        identifierName(childNode(specifier, "imported")) === required &&
        local !== undefined &&
        tree.nodes.some(
          ({ node, parent }) =>
            parent !== undefined && valueReference(tree, node, parent, local),
        )
      );
    });
  });
}

// The Pages Router may reach the provider through an alias of its own.
function pagesAppWrapped(path: string, content: string): boolean {
  try {
    const tree = parseJavaScript(path, content);
    return nodeArray(tree.program, "body").some((statement) => {
      const source = literalString(childNode(statement, "source"));
      return (
        source !== undefined &&
        /\/opencookie-provider(?:\.[jt]sx?)?$/u.test(source) &&
        usesIntegration(tree, source, "OpenCookieRoot")
      );
    });
  } catch {
    return false;
  }
}

// Recognize the generated placement only to suppress the hand-edit notice.
function providerWired(
  path: string,
  parsed: ParsedJavaScript,
  framework: EntryFramework,
): boolean {
  const target =
    framework === "react-vite"
      ? renderArgument(path, parsed)
      : nextTarget(path, parsed, framework === "next-app");
  const provider = uniqueNode(
    path,
    parsed.nodes
      .filter(({ node }) => jsxElementName(node) === "OpenCookieRoot")
      .map(({ node }) => node),
  );
  return (
    target.start === provider.start &&
    target.end === provider.end &&
    hasNoJsxAttributes(provider) &&
    semanticJsxChildren(provider).length > 0
  );
}

function wrapEntry(
  path: string,
  parsed: ParsedJavaScript,
  framework: EntryFramework,
  content: string,
): string {
  if (framework === "vue-vite") return vueEntry(path, parsed, content);
  const layout = framework === "next-app";
  const react = framework === "react-vite";
  const target = react
    ? renderArgument(path, parsed)
    : nextTarget(path, parsed, layout);
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  // Keep the published starter spacing even for a single inline JSX argument.
  const indent = react ? "  " : "    ";
  const original = content.slice(target.start, target.end);
  const children = layout
    ? original
    : eol + indent + "  " + original + eol + indent;
  return spliceNode(
    content,
    target,
    `<OpenCookieRoot>${children}</OpenCookieRoot>`,
  );
}

function wireEntry(
  path: string,
  content: string,
  framework: EntryFramework,
): WiringChanges {
  const vue = framework === "vue-vite";
  const names = vue
    ? ["initializeOpenCookie", "openCookiePlugin"]
    : ["OpenCookieRoot"];
  const source = entryImports[framework];
  const importLine = `import { ${names.join(", ")} } from "${source}";`;
  const hint = entryHint(path, framework, importLine);
  try {
    const parsed = parseJavaScript(path, content);
    const managed = (tree: ParsedJavaScript) =>
      names.every(
        (name) =>
          hasNamedImport(tree, source, name) &&
          hasExclusiveModuleBinding(tree, name),
      ) &&
      (vue ? isVueWired(path, tree) : providerWired(path, tree, framework));
    let marked = false;
    try {
      marked = validateExistingMarker(
        path,
        content,
        { import: importLine },
        () => true,
      );
    } catch {
      throw new CliConflictError(
        [path],
        "Repair the import marker pair or remove the marker comments before retrying.",
      );
    }
    const missing = names.filter(
      (name) => !usesIntegration(parsed, source, name),
    );
    if (!missing.length) {
      if (marked) {
        try {
          if (managed(parsed)) return { edits: [], files: [] };
        } catch (error) {
          if (!(error instanceof CliConflictError)) throw error;
        }
      }
      return { edits: [], files: [], manualEntry: path };
    }
    if (
      marked ||
      parsed.nodes.some(
        ({ node }) =>
          node.type === "ImportDeclaration" &&
          literalString(childNode(node, "source")) === source &&
          !isTypeOnlyModule(node),
      )
    )
      throw new CliConflictError(
        [path],
        `Import and use ${missing.join(" and ")} in the entry.`,
      );
    assertBindingsAvailable(path, parsed, names);
    for (const { node } of parsed.nodes) {
      const specifier = literalString(childNode(node, "source"));
      if (
        (node.type === "ImportDeclaration" &&
          !isTypeOnlyModule(node) &&
          (specifier?.startsWith("@opencookie-dev/") ||
            /(?:^|\/)opencookie-provider(?:\.[jt]sx?)?$/u.test(
              specifier ?? "",
            ) ||
            specifier?.endsWith("/opencookie") ||
            specifier === source)) ||
        jsxElementName(node) === "OpenCookieRoot" ||
        (vue &&
          node.type === "CallExpression" &&
          (identifierName(childNode(node, "callee")) ===
            "initializeOpenCookie" ||
            (methodReceiver(node, "use") &&
              identifierName(callArguments(node)[0]) === "openCookiePlugin")))
      )
        throw new CliConflictError([path]);
    }
    const transformed = prependJavaScriptIntegration(
      parsed,
      wrapEntry(path, parsed, framework, content),
      importLine,
    );
    if (!managed(parseJavaScript(path, transformed)))
      throw new CliConflictError([path]);
    return { edits: [edit(path, content, transformed)], files: [] };
  } catch (error) {
    if (error instanceof CliConflictError)
      throw new CliConflictError(
        [path],
        [error.hint, hint].filter(Boolean).join(" "),
      );
    throw error;
  }
}

// Default resolve.extensions in lookup order.
const viteExtensions = [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];

// Read literal URL settings without running site code. Computed settings and
// plugins are outside the static initializer's view.
async function vitePaths(fs: FileSystemPort) {
  const paths = { base: "", publicDir: "public" };
  for (const ext of ["js", "mjs", "ts", "cjs", "mts", "cts"]) {
    const path = "vite.config." + ext;
    if (!(await fs.exists(path))) continue;
    const source = await fs.readFile(path);
    try {
      const parsed = parseJavaScript(path, source, "ts");
      const exported = nodeArray(parsed.program, "body").find(
        (node) => node.type === "ExportDefaultDeclaration",
      );
      if (!exported) return paths;
      const config = unwrapExpression(childNode(exported, "declaration"));
      const object =
        config?.type === "CallExpression" &&
        identifierName(childNode(config, "callee")) === "defineConfig"
          ? callArguments(config)[0]
          : config;
      if (object?.type !== "ObjectExpression") return paths;
      for (const field of nodeArray(object, "properties")) {
        const name = staticPropertyKey(field);
        const value = childNode(field, "value");
        if (name === "base")
          paths.base = (staticString(value) ?? "").replace(/\/?$/u, "/");
        if (name === "publicDir")
          paths.publicDir =
            value?.["value"] === false ? "" : (staticString(value) ?? "public");
      }
    } catch (error) {
      if (!(error instanceof CliConflictError)) throw error;
    }
    break;
  }
  return paths;
}

// A public file is served verbatim. Source modules use the exact file first,
// then a TypeScript source for a JavaScript URL, then resolve.extensions.
async function resolveViteScript(
  fs: FileSystemPort,
  path: string,
  publicDir: string,
) {
  if (
    publicDir &&
    (await fs.exists(publicDir.replace(/\/$/u, "") + "/" + path))
  )
    return null;
  if (await fs.exists(path)) return path;
  const source = path.replace(/\.([cm]?)js(x?)$/u, ".$1ts$2");
  if (source !== path && (await fs.exists(source))) return source;
  if (path.endsWith(".js") && (await fs.exists(source + "x")))
    return source + "x";
  for (const extension of viteExtensions) {
    if (await fs.exists(path + extension)) return path + extension;
  }
  return undefined;
}

async function viteScript(
  fs: FileSystemPort,
  framework: "react-vite" | "vue-vite",
): Promise<string | undefined> {
  if (!(await fs.exists("index.html"))) return undefined;
  const document = parseMarkup(await fs.readFile("index.html"), false);
  const { base, publicDir } = await vitePaths(fs);
  const entries = new Set<string>();
  for (const { node } of markupVisits(document)) {
    if (node.tagName !== "script") continue;
    const attrs = markupAttributes(node);
    const src = attrs.get("src")?.trim();
    if (attrs.get("type")?.trim().toLowerCase() !== "module" || !src) continue;
    const url = src.split(/[?#]/u, 1)[0] ?? "";
    if (
      /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(url) ||
      /^\/@(?:vite\/|id\/|react-refresh$)/u.test(url)
    )
      continue;
    const relative = url.replace(/^%BASE_URL%\/?/u, "");
    const path = relative.replace(/^(?:\.\/|\/)/u, "");
    const missing = new CliConflictError(
      ["index.html"],
      'Entry file was not found. Check the <script type="module" src="' +
        src +
        '"></script> path, then run init again.',
    );
    if (
      !path ||
      /[:\\]/u.test(path) ||
      path.split("/").some((part) => !part || part === ".." || part === ".")
    )
      throw missing;
    try {
      const local = await resolveViteScript(fs, path, publicDir);
      // A deployed base can also appear on absolute URLs in index.html.
      const resolved =
        local === undefined && base && relative.startsWith(base)
          ? await resolveViteScript(fs, relative.slice(base.length), publicDir)
          : local;
      if (resolved === undefined) throw missing;
      if (resolved !== null) entries.add(resolved);
    } catch (error) {
      if (error instanceof PathOutsideProjectError) throw missing;
      throw error;
    }
  }
  // An additional module can install a plugin or collect metrics. Only choose
  // automatically when exactly one script mounts an application we can wire.
  if (entries.size > 1) {
    const apps: string[] = [];
    for (const entry of entries) {
      try {
        wireEntry(entry, await fs.readFile(entry), framework);
        apps.push(entry);
      } catch (error) {
        if (!(error instanceof CliConflictError)) throw error;
      }
    }
    if (apps.length === 1) return apps[0];
    throw new CliConflictError(
      [...entries],
      "Choose one application entry in index.html, then run init again.",
    );
  }
  return [...entries][0];
}

function missingEntry(
  paths: readonly string[],
  instruction: string,
): CliConflictError {
  const message = `Entry file was not found. Tried ${paths.join(", ")}. ${instruction} Then run init again.`;
  return new CliConflictError([], message);
}

async function viteWiring(
  fileSystem: FileSystemPort,
  framework: "react-vite" | "vue-vite",
): Promise<WiringChanges> {
  const paths =
    framework === "react-vite"
      ? (["src/main.tsx", "src/main.jsx"] as const)
      : (["src/main.ts", "src/main.js"] as const);
  const path =
    (await viteScript(fileSystem, framework)) ??
    (await findExistingPath(fileSystem, paths));
  if (!path)
    throw missingEntry(
      paths,
      'Point index.html at your entry with a single <script type="module" src="/src/…"></script> using its actual file name, or create one of the files above.',
    );
  if (!/^src\/[^/]+$/u.test(path))
    throw new CliConflictError(
      [path],
      `Move the entry directly into src/ beside the generated integration, update its imports and the module script in index.html, then run init again.`,
    );
  return wireEntry(path, await fileSystem.readFile(path), framework);
}

async function nextAppWiring(
  fileSystem: FileSystemPort,
): Promise<WiringChanges> {
  const root = await nextRouterRoot(fileSystem, "app");
  const candidates = [
    `${root}/layout.tsx`,
    `${root}/layout.jsx`,
    `${root}/layout.ts`,
    `${root}/layout.js`,
  ];
  const path = await findExistingPath(fileSystem, candidates);
  if (path === undefined)
    throw missingEntry(
      candidates,
      "Create layout.jsx in the app folder with export default function Layout({ children }) { return <html><body>{children}</body></html> }.",
    );
  return wireEntry(path, await fileSystem.readFile(path), "next-app");
}

async function nextPagesWiring(
  fileSystem: FileSystemPort,
): Promise<WiringChanges> {
  const root = await nextRouterRoot(fileSystem, "pages");
  const path = await findExistingPath(fileSystem, [
    `${root}/_app.tsx`,
    `${root}/_app.jsx`,
    `${root}/_app.ts`,
    `${root}/_app.js`,
  ]);
  const importLine = 'import { OpenCookieRoot } from "../opencookie-provider";';
  const previousImportLine =
    'import { OpenCookieRoot } from "./opencookie-provider.js";';
  const generatedContent = `// opencookie:init:generated\n${importLine}\n// /opencookie:init:generated\nimport type { AppProps } from "next/app";\n\nexport default function App({ Component, pageProps }: AppProps) {\n  return (\n    <OpenCookieRoot>\n      <Component {...pageProps} />\n    </OpenCookieRoot>\n  );\n}\n`;
  const previousGeneratedContent = generatedContent.replace(
    importLine,
    previousImportLine,
  );
  const legacyGeneratedContent = previousGeneratedContent.replace(
    "// /opencookie:init:generated",
    "// /opencookie:init",
  );
  if (path === undefined) {
    return {
      edits: [],
      files: [
        {
          content: generatedContent,
          path: `${root}/_app.tsx`,
        },
      ],
    };
  }
  const content = await fileSystem.readFile(path);
  if (
    content === previousGeneratedContent ||
    content === legacyGeneratedContent
  ) {
    return {
      edits: [edit(path, content, generatedContent)],
      files: [],
      managedPaths: [path],
    };
  }
  if (content === generatedContent) {
    return { edits: [], files: [{ content, path }] };
  }
  return wireEntry(path, content, "next-pages");
}

function insertConfigItem(
  content: string,
  container: SyntaxNode,
  item: string,
): string {
  const start = container.start + 1;
  const lineBreak = content.includes("\r\n") ? "\r\n" : "\n";
  const prefix = content.slice(
    content.lastIndexOf("\n", container.start) + 1,
    start,
  );
  const base = /^[\t ]*/u.exec(prefix)?.[0] ?? "";
  const rest = content.slice(start, container.end);
  const nextIndent = /^[\t ]*\r?\n([\t ]*)\S/u.exec(rest)?.[1];
  const unit = base || "  ";
  const indent =
    nextIndent && nextIndent.length > base.length ? nextIndent : base + unit;
  const suffix = /^[\t ]*\r?\n/u.test(rest)
    ? ""
    : lineBreak +
      (rest.startsWith("]") || rest.startsWith("}") ? base : indent);
  const block = [
    "",
    `${indent}// opencookie:init:config`,
    `${indent}${item},`,
    `${indent}// /opencookie:init:config`,
  ].join(lineBreak);
  return spliceNode(content, { start, end: start }, block + suffix);
}

/** A type import is erased, so it never adds the integration. */
function isTypeOnlyModule(node: SyntaxNode): boolean {
  if (node["importKind"] === "type" || node["exportKind"] === "type")
    return true;
  const specifiers = nodeArray(node, "specifiers");
  return (
    specifiers.length > 0 &&
    specifiers.every(
      (specifier) =>
        specifier["importKind"] === "type" ||
        specifier["exportKind"] === "type",
    )
  );
}

/**
 * Refuses a config that may already register the adapter. Before init adds its
 * entry, a mention of the package outside the config object counts too, since a
 * variable can carry it into the list. Other settings never register it. In a
 * wired config, only the list and real imports count.
 */
function assertNoOtherIntegration(
  path: string,
  parsed: ParsedJavaScript,
  adapter: string,
  object: SyntaxNode,
  list: SyntaxNode | undefined,
  owned: readonly SourceRange[] | undefined,
): void {
  const ignored = [
    ...(owned ?? []),
    ...parsed.nodes.flatMap(({ node }) =>
      childNode(node, "source") && isTypeOnlyModule(node) ? [node] : [],
    ),
  ];
  for (const { node } of parsed.nodes) {
    if (ignored.some((range) => rangeContains(range, node.start, node.end)))
      continue;
    const inList =
      list !== undefined && rangeContains(list, node.start, node.end);
    if (
      staticString(childNode(node, "source")) === adapter ||
      (node.type === "CallExpression" &&
        identifierName(childNode(node, "callee")) === "require" &&
        staticString(callArguments(node)[0]) === adapter) ||
      ((inList ||
        (owned === undefined &&
          !rangeContains(object, node.start, node.end))) &&
        staticString(node) === adapter) ||
      (inList &&
        adapter === "@opencookie-dev/astro" &&
        node.type === "CallExpression" &&
        identifierName(childNode(node, "callee")) === "openCookie")
    ) {
      throw new CliConflictError([path]);
    }
  }
}

const astroClient = 'openCookie({ entrypoint: "/src/opencookie.client.ts" })';
// Give every Astro page the same CSS before
// ClientRouter swaps heads, independently of the once-only browser module.
const astroGroup = `${astroClient}, { name: "opencookie:styles", hooks: { "astro:config:setup"({ injectScript }) { injectScript("page-ssr", 'import "/src/opencookie.styles.js";'); } } }`;

function configListWiring(
  path: string,
  content: string,
  framework: "nuxt" | "astro",
  resumeClient = false,
): WiringChanges {
  const astro = framework === "astro";
  const key = astro ? "integrations" : "modules";
  const legacyProperty = `integrations: [${astroClient}]`;
  const importLine = 'import openCookie from "@opencookie-dev/astro";';
  const migrated = astro
    ? migrateLegacyAstroWiring(path, content, importLine, legacyProperty)
    : undefined;
  const source = migrated ?? content;
  const parsed = parseJavaScript(path, source);
  if (astro && !hasNamedImport(parsed, "astro/config", "defineConfig")) {
    throw new CliConflictError([path]);
  }
  const object = directDefaultObjectConfig(
    path,
    parsed,
    astro ? "defineConfig" : "defineNuxtConfig",
  );
  const property = targetConfigProperty(path, object, key);
  const list = property && childNode(property, "value");
  if (
    property &&
    (property["computed"] ||
      property["shorthand"] ||
      list?.type !== "ArrayExpression")
  ) {
    throw new CliConflictError([path]);
  }

  // Keep the actual first slot. Filtering out holes could accept a displaced entry.
  const elements = list?.["elements"];
  const first =
    Array.isArray(elements) && isSyntaxNode(elements[0])
      ? elements[0]
      : undefined;
  const second =
    Array.isArray(elements) && isSyntaxNode(elements[1])
      ? elements[1]
      : undefined;
  const legacy =
    resumeClient ||
    (first &&
      source.slice(first.start, first.end) === astroClient &&
      (!second || source.slice(first.start, second.end) !== astroGroup));
  const entry = astro
    ? legacy
      ? astroClient
      : astroGroup
    : '["@opencookie-dev/nuxt", { storeModule: "~~/opencookie-store" }]';
  const generatedProperty = `${key}: [${entry}]`;
  const adapter = `@opencookie-dev/${framework}`;
  const wholeProperty =
    property !== undefined &&
    source.slice(property.start, property.end) === generatedProperty;
  const item = wholeProperty ? generatedProperty : entry;
  const managed = validateExistingMarker(
    path,
    source,
    { config: `${item},`, ...(astro ? { import: importLine } : {}) },
    (ranges) => {
      const owned = wholeProperty ? property : first;
      const configRange = ranges.get("config");
      if (
        !owned ||
        !configRange ||
        !rangeContains(configRange, owned.start, owned.end) ||
        source.slice(owned.start, owned.end) !==
          (astro && !wholeProperty ? astroClient : item)
      )
        return false;
      const importRange = ranges.get("import");
      assertNoOtherIntegration(path, parsed, adapter, object, list, [
        owned,
        ...(importRange ? [importRange] : []),
      ]);
      return (
        !astro ||
        (hasDefaultImport(parsed, adapter, "openCookie") &&
          hasExclusiveModuleBinding(parsed, "openCookie"))
      );
    },
  );
  if (managed) {
    return {
      edits: migrated === undefined ? [] : [edit(path, content, migrated)],
      files: [],
    };
  }
  if (astro) assertBindingsAvailable(path, parsed, ["openCookie"]);
  assertNoOtherIntegration(path, parsed, adapter, object, list, undefined);
  const transformed =
    list === undefined
      ? insertConfigItem(content, object, generatedProperty)
      : insertConfigItem(content, list, entry);
  const result = astro
    ? prependJavaScriptIntegration(parsed, transformed, importLine)
    : transformed;
  // The import is placed by text, so prove the result before it is written.
  parseJavaScript(path, result);
  return { edits: [edit(path, content, result)], files: [] };
}

async function nuxtWiring(fileSystem: FileSystemPort): Promise<WiringChanges> {
  const candidates = ["nuxt.config.ts", "nuxt.config.js", "nuxt.config.mjs"];
  const path = await findExistingPath(fileSystem, candidates);
  if (path === undefined)
    throw missingEntry(
      candidates,
      "Create nuxt.config.ts with export default defineNuxtConfig({}).",
    );
  const content = await fileSystem.readFile(path);
  return configListWiring(path, content, "nuxt");
}

async function svelteWiring(
  fileSystem: FileSystemPort,
): Promise<WiringChanges> {
  const path = "src/routes/+layout.svelte";
  // A relative specifier resolves on SvelteKit 2 and 3 alike: SvelteKit 3
  // dropped the generated `$lib` alias that earlier releases imported from.
  const specifier = "../lib/OpenCookieProvider.svelte";
  const legacySpecifier = "$lib/OpenCookieProvider.svelte";
  const importLineFor = (from: string) =>
    `  import OpenCookieProvider from "${from}";`;
  const generatedContentFor = (line: string) =>
    `<!-- opencookie:init:generated -->\n<script lang="ts">\n  // opencookie:init:import\n${line}\n  // /opencookie:init:import\n  let { children } = $props();\n</script>\n\n<OpenCookieProvider>\n  {@render children()}\n</OpenCookieProvider>\n<!-- /opencookie:init:generated -->\n`;
  const importLine = importLineFor(specifier);
  const legacyImportLine = importLineFor(legacySpecifier);
  const generatedContent = generatedContentFor(importLine);
  if (!(await fileSystem.exists(path))) {
    return {
      edits: [],
      files: [
        {
          content: generatedContent,
          path,
        },
      ],
    };
  }
  const content = await fileSystem.readFile(path);
  // A layout an earlier release wired with the `$lib` import stays as it is.
  if (
    content === generatedContent ||
    content === generatedContentFor(legacyImportLine)
  ) {
    return { edits: [], files: [{ content, path }] };
  }
  const root = parseSvelteMarkup(path, content);
  const script = topLevelInstanceScript(path, content, root);
  const js = svelteScriptContent(path, content, script).parsed;
  const wiredSpecifier = hasDefaultImport(
    js,
    legacySpecifier,
    "OpenCookieProvider",
  )
    ? legacySpecifier
    : specifier;
  if (
    validateExistingMarker(
      path,
      content,
      {
        import: importLineFor(wiredSpecifier),
        provider:
          "<OpenCookieProvider>\n  {@render children()}\n</OpenCookieProvider>",
      },
      () => isSvelteWired(path, content, wiredSpecifier),
    )
  )
    return { edits: [], files: [] };
  if (hasSvelteTemplateBinding(path, content, root, "OpenCookieProvider")) {
    throw new CliConflictError([path]);
  }
  const scripts = topLevelSvelteScripts(path, content, root);
  assertSvelteBindingsAvailable(path, content, scripts, script, [
    "OpenCookieProvider",
  ]);
  const scriptEnd = script.sourceCodeLocation?.startTag?.endOffset;
  const renderRanges = svelteRenderRanges(path, content);
  const render = renderRanges.length === 1 ? renderRanges[0] : undefined;
  if (render === undefined) throw new CliConflictError([path]);
  if (scriptEnd === undefined) throw new CliConflictError([path]);
  const immediateLineBreak = content.startsWith("\r\n", scriptEnd)
    ? "\r\n"
    : content.startsWith("\n", scriptEnd)
      ? "\n"
      : "";
  const lineBreak =
    immediateLineBreak || (content.includes("\r\n") ? "\r\n" : "\n");
  const operations = [
    {
      end: render.end,
      replacement:
        "<!-- opencookie:init:provider -->\n<OpenCookieProvider>\n  {@render children()}\n</OpenCookieProvider>\n<!-- /opencookie:init:provider -->",
      start: render.start,
    },
    {
      end: scriptEnd + immediateLineBreak.length,
      replacement: `${lineBreak}  // opencookie:init:import${lineBreak}${importLine}${lineBreak}  // /opencookie:init:import${lineBreak}`,
      start: scriptEnd,
    },
  ].sort((left, right) => right.start - left.start);
  let transformed = content;
  for (const operation of operations) {
    transformed = `${transformed.slice(0, operation.start)}${operation.replacement}${transformed.slice(operation.end)}`;
  }
  return { edits: [edit(path, content, transformed)], files: [] };
}

function exactOccurrenceCount(content: string, fragment: string): number {
  return content.split(fragment).length - 1;
}

function migrateLegacyAstroWiring(
  path: string,
  content: string,
  importLine: string,
  generatedProperty: string,
): string | undefined {
  const legacyImportBlock = `// opencookie:init\n${importLine}\n// /opencookie:init`;
  const legacyConfigBlock = `// opencookie:init\n  ${generatedProperty},\n  // /opencookie:init`;
  if (
    exactOccurrenceCount(content, legacyImportBlock) !== 1 ||
    exactOccurrenceCount(content, legacyConfigBlock) !== 1
  ) {
    return undefined;
  }
  const markers = sourceMarkers(path, content);
  const legacyImportStart = content.indexOf(legacyImportBlock);
  const legacyConfigStart = content.indexOf(legacyConfigBlock);
  if (
    markers.length !== 4 ||
    markers.some(({ label }) => label !== "") ||
    markers[0]?.closing !== false ||
    markers[1]?.closing !== true ||
    markers[2]?.closing !== false ||
    markers[3]?.closing !== true ||
    markers[0].start !== legacyImportStart ||
    markers[1].end !== legacyImportStart + legacyImportBlock.length ||
    markers[2].start !== legacyConfigStart ||
    markers[3].end !== legacyConfigStart + legacyConfigBlock.length
  ) {
    return undefined;
  }
  const parsed = parseJavaScript(path, content);
  const object = directDefaultObjectConfig(path, parsed, "defineConfig");
  const property = targetConfigProperty(path, object, "integrations");
  if (
    !hasNamedImport(parsed, "astro/config", "defineConfig") ||
    !hasDefaultImport(parsed, "@opencookie-dev/astro", "openCookie") ||
    !hasExclusiveModuleBinding(parsed, "openCookie") ||
    property === undefined ||
    content.slice(property.start, property.end) !== generatedProperty
  ) {
    return undefined;
  }
  return content
    .replace(
      legacyImportBlock,
      `// opencookie:init:import\n${importLine}\n// /opencookie:init:import`,
    )
    .replace(
      legacyConfigBlock,
      `// opencookie:init:config\n  ${generatedProperty},\n  // /opencookie:init:config`,
    );
}

async function astroWiring(
  fileSystem: FileSystemPort,
  resumeClient: boolean,
): Promise<WiringChanges> {
  const candidates = ["astro.config.mjs", "astro.config.ts", "astro.config.js"];
  const path = await findExistingPath(fileSystem, candidates);
  if (path === undefined)
    throw missingEntry(
      candidates,
      'Create astro.config.mjs with import { defineConfig } from "astro/config"; export default defineConfig({}).',
    );
  const content = await fileSystem.readFile(path);
  return configListWiring(path, content, "astro", resumeClient);
}

async function plainHtmlWiring(
  fileSystem: FileSystemPort,
  assets: PlainHtmlAssets,
): Promise<WiringChanges> {
  const path = "index.html";
  const content = await fileSystem.readFile(path);
  const script = assets.markup;
  if (
    validateExistingMarker(
      path,
      content,
      {
        script: (block) => isPlainLoaderBlock(path, block, assets),
      },
      () => isPlainHtmlWired(content, assets),
    )
  )
    return { edits: [], files: [] };
  const root = parseMarkup(content, false);
  if (markupVisits(root).some(({ node }) => isOwnLoader(node))) {
    throw new CliConflictError(
      [path],
      "The page already has an OpenCookie script that init did not add. Keep it and leave out init, or remove it first.",
    );
  }
  const bodies = markupVisits(root).filter(
    ({ node }) => node.tagName === "body",
  );
  const endTag = bodies[0]?.node.sourceCodeLocation?.endTag;
  if (bodies.length !== 1 || endTag === undefined)
    throw new CliConflictError(
      [path],
      "Add an explicit <body>...</body> around the page content, then run init again.",
    );
  const transformed = spliceNode(
    content,
    { end: endTag.startOffset, start: endTag.startOffset },
    `\n<!-- opencookie:init:script -->\n${script}\n<!-- /opencookie:init:script -->\n`,
  );
  return { edits: [edit(path, content, transformed)], files: [] };
}

function wiringChanges(
  framework: SupportedFramework,
  fileSystem: FileSystemPort,
  plainAssets: PlainHtmlAssets | undefined,
  resumeClient: boolean,
): Promise<WiringChanges> {
  switch (framework) {
    case "react-vite":
    case "vue-vite":
      return viteWiring(fileSystem, framework);
    case "next-app":
      return nextAppWiring(fileSystem);
    case "next-pages":
      return nextPagesWiring(fileSystem);
    case "nuxt":
      return nuxtWiring(fileSystem);
    case "sveltekit":
      return svelteWiring(fileSystem);
    case "astro":
      return astroWiring(fileSystem, resumeClient);
    case "plain-html":
      if (plainAssets === undefined) {
        throw new Error(
          "Plain HTML assets were not prepared. Init cannot continue with this installation.",
        );
      }
      return plainHtmlWiring(fileSystem, plainAssets);
  }
}

function nextStepsFor(
  framework: SupportedFramework,
  files: readonly GeneratedFile[],
  plainAssets?: PlainHtmlAssets,
  manualEntry?: string,
): readonly string[] {
  const integrationPaths = files
    .map((file) => file.path)
    .filter(
      (path) =>
        path !== ".opencookie-init.json" &&
        path !== "opencookie.config.ts" &&
        path !== "opencookie.policy.ts" &&
        path !== demoScriptAssetPath(framework),
    );
  if (framework === "plain-html") {
    return plainNextSteps(plainAssets);
  }
  return [
    `Review ${integrationPaths.join(" and ")}.`,
    manualEntry
      ? `Kept your own wiring in ${manualEntry}. Build the site and check that the window appears.`
      : "The generated provider, plugin, or integration is already wired into the detected application entrypoint.",
    "Replace the starter policy with the services and purposes your application actually uses.",
  ];
}

/** The init record is last. The integration itself also survives an interrupted run. */
async function writtenIntegration(
  fs: FileSystemPort,
  path: string,
  recorded: ReadonlySet<string>,
) {
  const sourcePath =
    recorded.size && path.endsWith(".html") ? "index.html" : path;
  const text = (await fs.exists(sourcePath))
    ? await fs.readFile(sourcePath)
    : undefined;
  if (text === undefined && !recorded.size) return undefined;
  if (path.endsWith(".html")) {
    const html = text ?? "";
    const markers = sourceMarkers("index.html", html);
    const block = html.slice(markers[0]?.end ?? 0, markers[1]?.start);
    const nodes = markupVisits(parseMarkup(block, true)).map(
      ({ node }) => node,
    );
    const attrs = nodes
      .filter((node) => node.tagName === "link")
      .map(markupAttributes)
      .find(
        (link) =>
          link.get("rel") === "stylesheet" &&
          /\/(?:templates|vendor\/opencookie)\/(panel|soft|minimal)\.css$/u.test(
            assetPath(link.get("href") ?? ""),
          ),
      );
    const source = nodes.find(isOwnLoader);
    const script = source ? markupAttributes(source) : undefined;
    const url = script?.get("src") ?? "";
    const href = attrs?.get("href") ?? "";
    const local = recorded.size
      ? recorded.has("vendor/opencookie/auto.iife.js")
      : assetPath(url) === "/vendor/opencookie/auto.iife.js";
    return {
      local,
      template: attrs
        ? parseTemplate(assetPath(href).split("/").at(-1)?.slice(0, -4))
        : ("default" as const),
      href,
      script: url,
      pin: script?.get("integrity") ?? "",
      integrity: attrs?.get("integrity") ?? "",
      demo: nodes.some(
        (node) =>
          isStarter(node) &&
          assetPath(markupAttributes(node).get("data-src") ?? "") ===
            "/opencookie-demo.js",
      ),
      block: block.trim(),
      snippet: recorded.size ? "" : html,
    };
  }
  if (!text) return { template: "default" as const };
  const js = path.endsWith(".svelte")
    ? svelteScriptContent(
        path,
        text,
        topLevelInstanceScript(path, text, parseSvelteMarkup(path, text)),
      ).parsed
    : parseJavaScript(path, text);
  for (const node of nodeArray(js.program, "body")) {
    if (node.type !== "ImportDeclaration" || isTypeOnlyModule(node)) continue;
    const source = literalString(childNode(node, "source")) ?? "";
    const match =
      /^@opencookie-dev\/vanilla\/templates\/(panel|soft|minimal)\.css$/u.exec(
        source,
      );
    if (match) return { template: parseTemplate(match[1]) };
  }
  return { template: "default" as const };
}

function styledIntegration(
  files: readonly GeneratedFile[],
  framework: SupportedFramework,
  template: Template,
  legacyEntry?: string,
): readonly GeneratedFile[] {
  const [entry, ...rest] = files;
  const line = templateImport(template);
  if (!entry) return files;
  if (framework === "astro") {
    if (legacyEntry === entry.path) return files;
    const start = { ...entry, path: "src/opencookie.start.ts" };
    const client = {
      path: entry.path,
      content: 'void import("./opencookie.start");\n',
    };
    if (legacyEntry)
      return [
        { ...start, content: line + "\n" + start.content },
        client,
        ...rest,
      ];
    return [
      { path: "src/opencookie.styles.ts", content: line + "\n" },
      start,
      client,
      ...rest,
    ];
  }
  if (!line) return files;
  // Keep the client directive first and stay inside Svelte's script.
  const styled = {
    ...entry,
    content: entry.content.replace(/^( *)import /mu, `$1${line}\n$1import `),
  };
  return [styled, ...rest];
}

/** Builds an initialization plan without changing the project. @public */
export async function planInitialization(
  fileSystem: FileSystemPort,
  projectRoot: string,
  options: PlanInitializationOptions = {},
): Promise<InitializationPlan> {
  const result = await prepareInitialization(fileSystem, projectRoot, options);
  if (!result) throw new Error("Missing initialization plan.");
  return result.plan;
}

async function prepareInitialization(
  fileSystem: FileSystemPort,
  projectRoot: string,
  options: PlanInitializationOptions,
  chooseTemplate?: CliPorts["chooseTemplate"],
) {
  const [framework, packageManager] = await Promise.all([
    detectFramework(fileSystem, projectRoot),
    detectPackageManager(fileSystem, projectRoot),
  ]);
  if (options.selfHost === true && framework !== "plain-html") {
    throw new Error(
      "--self-host is supported only for plain HTML projects. Run init again without --self-host.",
    );
  }
  const plain = framework === "plain-html";
  const bundled = plain ? [] : await integrationFiles(framework, fileSystem);
  const entry = bundled[0]?.path ?? ".opencookie/snippet.html";
  const recorded = await earlierGeneratedFiles(fileSystem);
  const styles = "src/opencookie.styles.ts";
  let starter = entry;
  if (framework === "astro") {
    const start = "src/opencookie.start.ts";
    if (recorded.has(styles) || (await fileSystem.exists(styles)))
      starter = styles;
    else if (await fileSystem.exists(start)) starter = start;
    else if (!recorded.has(entry) && !(await fileSystem.exists(entry)))
      starter = styles;
  }
  const oldAstro = framework === "astro" && starter !== styles;
  const previous = await writtenIntegration(fileSystem, starter, recorded);
  const page = previous && "local" in previous ? previous : undefined;
  if (plain && options.selfHost && page?.local === false) {
    throw new CliConflictError(
      ["index.html"],
      "This site loads OpenCookie from the CDN. Run init without --self-host to keep it. To switch, remove the block between the markers in index.html including both markers, delete .opencookie/snippet.html and .opencookie-init.json, then run init --self-host. Reapply your own changes to the block afterwards.",
    );
  }
  const local = page?.local ?? options.selfHost ?? false;
  const choice = previous?.template ?? options.template;
  // Earlier self-hosting ports supplied only the script. Load once so the
  // selected look and the files in the plan agree, including on retries.
  const asset =
    plain && local && choice === undefined && !chooseTemplate
      ? await options.loadVanillaBrowserAsset?.()
      : undefined;
  const selected =
    choice ??
    (chooseTemplate
      ? await chooseTemplate()
      : asset && !asset.loadStylesheet
        ? "default"
        : "panel");
  if (selected === undefined) return undefined;
  const template = parseTemplate(selected);
  const assets = !plain
    ? undefined
    : recorded.size && page?.local
      ? await linkedAssets(fileSystem, options, page)
      : await plainHtmlAssets(
          {
            ...options,
            selfHost: local,
            ...(asset
              ? { loadVanillaBrowserAsset: () => Promise.resolve(asset) }
              : {}),
          },
          template,
          page?.snippet,
        );
  const packages = frameworkPackages[framework];
  const common: GeneratedFile[] = plain
    ? [...(assets?.files ?? [])]
    : [
        {
          content: configurationTemplate(framework),
          path: "opencookie.config.ts",
        },
        {
          content: policyTemplate,
          path: "opencookie.policy.ts",
        },
        {
          content: demoScriptAsset,
          path: demoScriptAssetPath(framework),
        },
      ];
  const integration = plain
    ? await integrationFiles(framework, fileSystem, assets)
    : styledIntegration(
        bundled,
        framework,
        template,
        oldAstro ? starter : undefined,
      );
  const wiring = await wiringChanges(framework, fileSystem, assets, oldAstro);
  const entries: EntryFileSystem = fileSystem;
  for (const path of wiring.edits
    .map((edit) => edit.path)
    .concat(wiring.manualEntry ?? [])) {
    if (await entries.hasEntryLink?.(path))
      throw new CliConflictError(
        [path],
        `Replace the symbolic link in ${path} with an ordinary file or directory, adjust the relative imports, then run init again.`,
      );
  }
  // Write the choice before shared files so a retry can recover it.
  const generated = [...integration, ...common, ...wiring.files];
  if (!plain) await checkModuleSiblings(fileSystem, framework, generated);
  const marker = initRecord(
    framework,
    packages,
    generated,
    wiring.managedPaths,
    recorded,
    oldAstro,
  );
  const files = Object.freeze([marker, ...generated]);

  const nextSteps = [
    ...nextStepsFor(framework, files, assets, wiring.manualEntry),
  ];
  if (framework === "next-app") {
    const { pages } = await nextRouterPaths(fileSystem);
    const advice =
      pages && (await mixedRouterAdvice(fileSystem, pages, pagesAppWrapped));
    if (advice) nextSteps.push(advice);
  }
  const plan: InitializationPlan = {
    edits: wiring.edits,
    files,
    framework,
    ...(framework === "plain-html"
      ? {}
      : { installCommand: buildInstallCommand(packageManager, packages) }),
    nextSteps,
    packages,
    packageManager,
    projectRoot,
  };
  return {
    plan,
    template,
    recorded,
    retainedEntry: !recorded.size && previous && !plain ? starter : undefined,
  };
}

/** Applies a fully preflighted plan and never overwrites differing files. @public */
export async function initializeProject(
  ports: CliPorts,
  options: InitializeProjectOptions,
): Promise<InitializeProjectResult> {
  return ports.fileSystem.withLock(".opencookie-init.lock", () =>
    initializeProjectWhileLocked(ports, options),
  );
}

function dropOneTrailingPeriod(message: string): string {
  return message.endsWith(".") ? message.slice(0, -1) : message;
}

async function initializeProjectWhileLocked(
  ports: CliPorts,
  options: InitializeProjectOptions,
): Promise<InitializeProjectResult> {
  const prepared = await prepareInitialization(
    ports.fileSystem,
    options.projectRoot,
    {
      ...options,
      ...(ports.loadVanillaBrowserAsset === undefined
        ? {}
        : { loadVanillaBrowserAsset: ports.loadVanillaBrowserAsset }),
    },
    options.yes ? undefined : ports.chooseTemplate,
  );
  if (!prepared) return { status: "cancelled" };
  const { plan, template } = prepared;
  const { missing, conflicts } = await checkFiles(
    ports.fileSystem,
    plan,
    prepared.recorded,
  );
  if (conflicts.length > 0) throw new CliConflictError(conflicts.sort());
  const notice = plan.nextSteps.find((step) =>
    step.startsWith("Kept your own wiring in "),
  );
  if (missing.length === 0 && plan.edits.length === 0) {
    if (notice && options.template === undefined) ports.writeLine(notice);
    ports.writeLine(
      options.template === undefined
        ? "OpenCookie is already initialized. No files changed."
        : `Template: ${template}. To switch, see https://docs.opencookie.dev/recipes/a11y-i18n-theming/#choose-a-window`,
    );
    for (const step of plan.nextSteps)
      if (step.startsWith("Pages in ")) ports.writeLine(`Next: ${step}`);
    return { framework: plan.framework, status: "unchanged" };
  }

  if (
    !options.yes &&
    !(await ports.confirm(
      `Initialize OpenCookie for ${frameworkLabels[plan.framework]}, create ${String(missing.length)} files, and update ${String(plan.edits.length)} entrypoints?`,
    ))
  ) {
    return { status: "cancelled" };
  }

  if (plan.installCommand !== undefined) {
    const manager = plan.packageManager;
    try {
      await ports.command.run(
        plan.installCommand.command,
        plan.installCommand.args,
        plan.projectRoot,
      );
    } catch (error: unknown) {
      const original = dropOneTrailingPeriod(
        error instanceof Error ? error.message : String(error),
      );
      const files = missing.map(({ path }) => path).sort();
      const retry = files.length
        ? `; it then creates ${files.join(", ")}.`
        : ".";
      const approval =
        manager === "pnpm"
          ? ` If pnpm lists ignored build scripts, run pnpm approve-builds in ${resolve(plan.projectRoot)} first.`
          : "";
      throw new Error(
        `${original}. Init wrote nothing itself; ${manager} may have changed package.json and its lockfile. Fix the install as shown above and run init again${retry}${approval}`,
        {
          cause: error,
        },
      );
    }
  }
  // The record is written last, so it never describes a run that stopped. A
  // rerun finds what was written unchanged and completes the rest.
  const written: string[] = [];
  const record = missing.find((file) => file.path === INIT_RECORD_PATH);
  try {
    for (const file of missing) {
      if (file === record) continue;
      const directory = dirname(file.path);
      if (directory !== ".") await ports.fileSystem.mkdir(directory);
      await ports.fileSystem.writeFile(file.path, file.content);
      written.push(file.path);
    }
    for (const candidate of plan.edits) {
      await ports.fileSystem.replaceFile(
        candidate.path,
        candidate.expectedContent,
        candidate.content,
      );
      written.push(candidate.path);
    }
    if (record !== undefined) {
      await ports.fileSystem.writeFile(record.path, record.content);
    }
  } catch (error: unknown) {
    const detail = dropOneTrailingPeriod(
      error instanceof Error ? error.message : String(error),
    );
    throw new Error(
      `${detail}. Init stopped after writing ${written.length === 0 ? "nothing" : written.join(", ")}. Fix the cause and run init again to finish.`,
      { cause: error },
    );
  }

  ports.writeLine(
    `OpenCookie initialized for ${frameworkLabels[plan.framework]}.`,
  );
  const manual = prepared.retainedEntry;
  const requested = options.template;
  if (manual && requested && requested !== template) {
    const line = templateImport(requested);
    const existing = templateImport(template);
    ports.writeLine(
      manual === "src/opencookie.client.ts" ||
        manual === "src/opencookie.start.ts"
        ? `For this older Astro layout, see https://docs.opencookie.dev/recipes/a11y-i18n-theming/#choose-a-window`
        : !line
          ? `For default, remove the template import in ${manual}.`
          : existing
            ? `In ${manual}, replace ${existing} with ${line}`
            : `To use ${requested}, add ${line} in ${manual}.`,
    );
  } else ports.writeLine(`Template: ${template}.`);
  for (const nextStep of plan.nextSteps)
    ports.writeLine(nextStep === notice ? nextStep : `Next: ${nextStep}`);
  return { framework: plan.framework, status: "initialized" };
}
