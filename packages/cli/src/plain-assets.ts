import { createHash } from "node:crypto";
import type { FileSystemPort } from "./contracts.js";
import type { GeneratedFile, PlanInitializationOptions } from "./contracts.js";
import { PUBLISHED_LOADERS } from "./published-loaders.js";
import { plainStyle, type Template } from "./templates.js";

export interface PlainHtmlAssets {
  readonly bootstrapIntegrity: string;
  readonly bootstrapSource: string;
  readonly files: readonly GeneratedFile[];
  readonly markup: string;
  readonly update?: string;
  readonly selfHosted: boolean;
}

export const demoScriptAsset = `globalThis.__openCookieDemoRuns =
  (globalThis.__openCookieDemoRuns ?? 0) + 1;
`;

export const plainDemoResource =
  '<script type="text/plain" data-src="/opencookie-demo.js" data-oc-resource="opencookie-demo-script" data-oc-category="analytics"></script>';

function checksum(content: string) {
  return "sha384-" + createHash("sha384").update(content).digest("base64");
}

const scriptPath = "vendor/opencookie/auto.iife.js";

// Before templates, init wrote the same-origin script first. Only recognize
// known loader bytes without a record or snippet to prove ownership.
export async function interruptedLocalInstall(
  fs: FileSystemPort,
  current: string,
) {
  if (!(await fs.exists(scriptPath))) return undefined;
  const bytes = await fs.readFile(scriptPath);
  const hash = checksum(bytes);
  if (hash !== current && !Object.values(PUBLISHED_LOADERS).includes(hash))
    return undefined;
  return { local: true, template: "default" as const, integrity: "" };
}

export async function selfHostedAssets(
  options: PlanInitializationOptions,
  template: Template,
  fs: FileSystemPort,
  previous?: { integrity: string; snippet?: string },
): Promise<PlainHtmlAssets> {
  if (options.loadVanillaBrowserAsset === undefined) {
    throw new Error(
      "Self-hosted plain HTML initialization requires the installed vanilla browser asset. Reinstall opencookie or run init without --self-host.",
    );
  }
  const asset = await options.loadVanillaBrowserAsset();
  if (
    asset.content.length === 0 ||
    !/^sha384-[A-Za-z\d+/]{64}$/u.test(asset.integrity)
  ) {
    throw new Error(
      "The installed vanilla browser asset is invalid. Reinstall opencookie or run init without --self-host.",
    );
  }
  const actualIntegrity = checksum(asset.content);
  if (asset.integrity !== actualIntegrity) {
    throw new Error(
      "The installed vanilla browser asset integrity does not match its content. Reinstall opencookie or run init without --self-host.",
    );
  }

  const bootstrapSource = "/" + scriptPath;
  const existing =
    previous && (await fs.exists(scriptPath))
      ? await fs.readFile(scriptPath)
      : undefined;
  const integrity =
    existing === undefined ? asset.integrity : checksum(existing);
  const css = "vendor/opencookie/" + template + ".css";
  const restore = previous && template !== "default" && !(await fs.exists(css));
  const style = await plainStyle(
    previous && !previous.snippet && !restore ? "default" : template,
    bootstrapSource,
    asset,
  );
  if (restore && checksum(style.files[0]?.content ?? "") !== previous.integrity)
    throw new Error(
      `Missing ${css}. Copy templates/${template}.css from the @opencookie-dev/vanilla release matching the link integrity in index.html to ${css}, then run init again.`,
    );
  const bootstrap = `<script defer src="${bootstrapSource}" integrity="${integrity}" crossorigin="anonymous" data-oc-policy-version="policy-1" data-oc-storage-key="opencookie.consent" data-oc-purpose-id="analytics" data-oc-purpose-label="Analytics" data-oc-purpose-description="Understand aggregate site usage."></script>`;
  return {
    bootstrapIntegrity: integrity,
    ...(integrity === asset.integrity
      ? {}
      : {
          update: `To update ${scriptPath}, copy dist/auto.iife.js from the installed @opencookie-dev/vanilla to ${scriptPath} and set the script integrity to ${asset.integrity} in index.html and .opencookie/snippet.html.`,
        }),
    bootstrapSource,
    files: [
      ...style.files,
      { content: existing ?? asset.content, path: scriptPath },

      { content: demoScriptAsset, path: "opencookie-demo.js" },
    ],
    markup: [bootstrap, style.link, plainDemoResource]
      .filter(Boolean)
      .join("\n"),
    selfHosted: true,
  };
}

export function plainNextSteps(
  plainAssets?: PlainHtmlAssets,
): readonly string[] {
  return plainAssets?.selfHosted === true
    ? [
        ...(plainAssets.files.some((file) => file.path.endsWith(".css"))
          ? [
              "Keep the stylesheet link together with both scripts when moving the snippet into a layout.",
            ]
          : []),
        "The installed browser bundle was copied to vendor/opencookie and wired as an integrity-bound same-origin script.",
        "Customize the data-oc-* attributes in index.html and .opencookie/snippet.html if the starter purpose does not match your site.",
      ]
    : [
        "The pinned CDN bootstrap is wired into index.html; .opencookie/snippet.html contains the same standalone markup.",
        "Customize the data-oc-* attributes in index.html and .opencookie/snippet.html if the starter purpose does not match your site.",
      ];
}
