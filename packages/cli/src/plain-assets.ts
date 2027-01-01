import { CliConflictError } from "./conflict.js";
import { createHash } from "node:crypto";
import type { FileSystemPort } from "./contracts.js";
import type { GeneratedFile, PlanInitializationOptions } from "./contracts.js";
import { PUBLISHED_LOADERS } from "./published-loaders.js";
import { plainStyle, type Template } from "./templates.js";

function checksum(bytes: Uint8Array) {
  return "sha384-" + createHash("sha384").update(bytes).digest("base64");
}

export interface PlainHtmlAssets {
  readonly bootstrapIntegrity: string;
  readonly bootstrapSource: string;
  readonly files: readonly GeneratedFile[];
  readonly markup: string;
  readonly selfHosted: boolean;
}

export const demoScriptAsset = `globalThis.__openCookieDemoRuns =
  (globalThis.__openCookieDemoRuns ?? 0) + 1;
`;

export const plainDemoResource =
  '<script type="text/plain" data-src="/opencookie-demo.js" data-oc-resource="opencookie-demo-script" data-oc-category="analytics"></script>';

const scriptPath = "vendor/opencookie/auto.iife.js";

export function assetPath(url: string) {
  return url.split(/[?#]/u, 1)[0] ?? "";
}

function loaderRelease(pin: string) {
  const version = Object.keys(PUBLISHED_LOADERS).find(
    (version) => PUBLISHED_LOADERS[version] === pin,
  );
  return version ? "@" + version : "";
}

export async function linkedAssets(
  fs: FileSystemPort,
  options: PlanInitializationOptions,
  page: {
    script: string;
    pin: string;
    href: string;
    integrity: string;
    template: Template;
    block: string;
  },
): Promise<PlainHtmlAssets> {
  const files: GeneratedFile[] = [];
  if (assetPath(page.script) === "/" + scriptPath) {
    const missing = !(await fs.exists(scriptPath));
    if (!fs.readBytes && !missing)
      throw new Error(
        "Provide readBytes to verify the local loader, then run init again.",
      );
    const bytes = missing ? undefined : await fs.readBytes?.(scriptPath);
    if (!bytes || checksum(bytes) !== page.pin)
      throw new CliConflictError(
        ["index.html"],
        `${missing ? "Missing " + scriptPath : scriptPath + " does not match the page integrity"}. Restore ${scriptPath} from version control or copy dist/auto.iife.js from the @opencookie-dev/vanilla${loaderRelease(page.pin)} release that supplied it, then run init again.`,
      );
  }
  const name = page.template;
  const css = "vendor/opencookie/" + name + ".css";
  if (
    name !== "default" &&
    assetPath(page.href) === "/" + css &&
    !(await fs.exists(css))
  ) {
    const asset = await options.loadVanillaBrowserAsset?.();
    const content = await asset?.loadStylesheet?.(name);
    if (
      content === undefined ||
      checksum(Buffer.from(content)) !== page.integrity
    )
      throw new Error(
        `Missing ${css}. Copy templates/${name}.css from the @opencookie-dev/vanilla release matching the link integrity in index.html to ${css}, then run init again.`,
      );
    files.push({ path: css, content });
  }
  return {
    bootstrapIntegrity: page.pin,
    bootstrapSource: page.script,
    files,
    markup: page.block,
    selfHosted: true,
  };
}

export async function selfHostedAssets(
  options: PlanInitializationOptions,
  template: Template,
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
  const actualIntegrity = checksum(Buffer.from(asset.content));
  if (asset.integrity !== actualIntegrity) {
    throw new Error(
      "The installed vanilla browser asset integrity does not match its content. Reinstall opencookie or run init without --self-host.",
    );
  }

  const bootstrapSource = "/" + scriptPath;
  const style = await plainStyle(template, bootstrapSource, asset);
  const bootstrap = `<script defer src="${bootstrapSource}" integrity="${asset.integrity}" crossorigin="anonymous" data-oc-policy-version="policy-1" data-oc-storage-key="opencookie.consent" data-oc-purpose-id="analytics" data-oc-purpose-label="Analytics" data-oc-purpose-description="Understand aggregate site usage."></script>`;
  return {
    bootstrapIntegrity: asset.integrity,
    bootstrapSource,
    files: [
      ...style.files,
      { content: asset.content, path: scriptPath },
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
