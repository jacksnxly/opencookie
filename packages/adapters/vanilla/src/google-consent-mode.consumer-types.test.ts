import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

// A site's Consent Mode command is typed by the site's own tsconfig. Most sites
// compile with strict but without exactOptionalPropertyTypes, as the usual
// framework templates do, so the forms the README and the docs show must keep
// their inferred parameters there too, with adsDataRedaction and without it.

const here = path.dirname(fileURLToPath(import.meta.url));
const core = path.resolve(here, "../../../core/src");

const TAG_TYPES = `
interface ConsentParams {
  ad_personalization?: "denied" | "granted";
  ad_storage?: "denied" | "granted";
  ad_user_data?: "denied" | "granted";
  analytics_storage?: "denied" | "granted";
  wait_for_update?: number;
}
interface CustomParams {
  [key: string]: unknown;
}
// One generic signature keyed by the command, as @types/gtag.js 0.0.20 types gtag.
interface TagCommands {
  config: [targetId: string, config?: CustomParams];
  consent: [action: "default" | "update" | (string & {}), params: ConsentParams];
  event: [name: string, params?: CustomParams];
  set: [targetId: string, config: CustomParams | boolean | string] | [config: CustomParams];
}
declare const gtag: <Command extends keyof TagCommands>(
  command: Command,
  ...args: TagCommands[Command]
) => void;
// The older typing, one overload per command.
declare const overloadedGtag: {
  (command: "config", targetId: string, config?: CustomParams): void;
  (command: "consent", action: "default" | "update" | (string & {}), params: ConsentParams): void;
  (command: "event", name: string, params?: CustomParams): void;
  (command: "set", targetId: string, config: CustomParams | boolean | string): void;
  (command: "set", config: CustomParams): void;
};
declare const dataLayer: unknown[];
`;

const IMPORTS = `
import { createGoogleConsentModeBroadcaster } from "@opencookie-dev/core/infrastructure";
import {
  bootstrapOpenCookie,
  bootstrapOpenCookieFromHead,
  type BootstrapOpenCookieOptions,
  type VanillaGoogleConsentModeOptions,
} from "@opencookie-dev/vanilla";
`;

const SITES = {
  "the usual forms": `${IMPORTS}${TAG_TYPES}
bootstrapOpenCookie({ googleConsentMode: { command: (...args) => gtag(...args), mapping: {} } });
bootstrapOpenCookie({ googleConsentMode: { command: (...args) => overloadedGtag(...args), mapping: {} } });
void bootstrapOpenCookieFromHead({
  googleConsentMode: { command: (...args) => gtag(...args), purposeMapping: {} },
});
bootstrapOpenCookie({
  googleConsentMode: { command: (...call) => { dataLayer.push(call); }, mapping: {}, mode: "basic" },
});
export const options: BootstrapOpenCookieOptions = {
  googleConsentMode: { command: (...args) => gtag(...args), mapping: {} },
};
export const consentMode: VanillaGoogleConsentModeOptions = {
  command: (...call) => { dataLayer.push(call); },
  purposeMapping: {},
};
createGoogleConsentModeBroadcaster({ command: (...args) => gtag(...args), mode: "basic" });
`,
  "the same forms with adsDataRedaction": `${IMPORTS}${TAG_TYPES}
bootstrapOpenCookie({ googleConsentMode: { adsDataRedaction: true, command: gtag, mapping: {} } });
bootstrapOpenCookie({ googleConsentMode: { adsDataRedaction: true, command: overloadedGtag, mapping: {} } });
bootstrapOpenCookie({
  googleConsentMode: { adsDataRedaction: true, command: (...args) => gtag(...args), mapping: {} },
});
bootstrapOpenCookie({
  googleConsentMode: { adsDataRedaction: true, command: (...args) => overloadedGtag(...args), mapping: {} },
});
void bootstrapOpenCookieFromHead({
  googleConsentMode: { adsDataRedaction: true, command: (...call) => { dataLayer.push(call); }, purposeMapping: {} },
});
export const options: BootstrapOpenCookieOptions = {
  googleConsentMode: { adsDataRedaction: true, command: (...args) => gtag(...args), mapping: {} },
};
export const consentMode: VanillaGoogleConsentModeOptions = {
  adsDataRedaction: false,
  command: (...call) => { dataLayer.push(call); },
  purposeMapping: {},
};
createGoogleConsentModeBroadcaster({ adsDataRedaction: true, command: (...args) => overloadedGtag(...args) });
// @ts-expect-error adsDataRedaction is a boolean, not a string.
bootstrapOpenCookie({ googleConsentMode: { adsDataRedaction: "true", command: gtag, mapping: {} } });
`,
} as const;
type Site = keyof typeof SITES;

const fileFor = (site: Site) =>
  path.join(here, `consumer-${site.replaceAll(" ", "-")}.ts`);

const compiled = new Map<boolean, ts.Program>();
/** Compiles every site against the sources, as a site's own tsc would. */
function program(exactOptionalPropertyTypes: boolean): ts.Program {
  const cached = compiled.get(exactOptionalPropertyTypes);
  if (cached !== undefined) return cached;
  const options: ts.CompilerOptions = {
    exactOptionalPropertyTypes,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    paths: {
      "@opencookie-dev/core": [path.join(core, "index.ts")],
      "@opencookie-dev/core/*": [path.join(core, "*.ts")],
      "@opencookie-dev/vanilla": [path.join(here, "index.ts")],
    },
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    types: [],
  };
  const virtual = new Map(
    (Object.keys(SITES) as Site[]).map((site) => [fileFor(site), SITES[site]]),
  );
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (fileName) => virtual.get(fileName) ?? readFile(fileName);
  host.fileExists = (fileName) => virtual.has(fileName) || fileExists(fileName);
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const source = virtual.get(fileName);
    return source === undefined
      ? getSourceFile(fileName, languageVersion, ...rest)
      : ts.createSourceFile(fileName, source, languageVersion, true);
  };
  const created = ts.createProgram({
    host,
    options,
    rootNames: [...virtual.keys()],
  });
  compiled.set(exactOptionalPropertyTypes, created);
  return created;
}

function errorsIn(site: Site, exactOptionalPropertyTypes: boolean): string[] {
  const built = program(exactOptionalPropertyTypes);
  const file = built.getSourceFile(fileFor(site));
  if (file === undefined) throw new Error(`${site} was not compiled.`);
  return [
    ...built.getSyntacticDiagnostics(file),
    ...built.getSemanticDiagnostics(file),
  ].map((diagnostic) => {
    const line =
      diagnostic.start === undefined
        ? 0
        : file.getLineAndCharacterOfPosition(diagnostic.start).line + 1;
    return `line ${String(line)}: TS${String(diagnostic.code)} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`;
  });
}

describe("a site's Consent Mode command keeps its inferred types", () => {
  it.each([
    ["the usual forms", false],
    ["the usual forms", true],
    ["the same forms with adsDataRedaction", false],
    ["the same forms with adsDataRedaction", true],
  ] as const)(
    "compiles %s with exactOptionalPropertyTypes %s",
    (site, exactOptionalPropertyTypes) => {
      expect(errorsIn(site, exactOptionalPropertyTypes)).toEqual([]);
    },
    120_000,
  );
});
