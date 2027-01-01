import { CliConflictError } from "./conflict.js";
import { createHash } from "node:crypto";
import type { FileSystemPort } from "./contracts.js";
import type { GeneratedFile, PlanInitializationOptions } from "./contracts.js";
import { PUBLISHED_LOADERS } from "./published-loaders.js";
import { plainStyle, type Template } from "./templates.js";

function checksum(bytes: Uint8Array) {
  return "sha384-" + createHash("sha384").update(bytes).digest("base64");
}

// Any SHA-384 pin may match, unless a stronger SHA-512 pin decides instead.
function matchesPin(bytes: Uint8Array, integrity: string) {
  const pins = integrity.split(/\s+/u);
  return (
    pins.includes(checksum(bytes)) &&
    !pins.some((pin) => pin.toLowerCase().startsWith("sha512-"))
  );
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
    demo: boolean;
  },
): Promise<PlainHtmlAssets> {
  const files: GeneratedFile[] = [];
  async function verify(path: string, pin: string, restore: string) {
    const bytes = fs.readBytes
      ? await fs.readBytes(path)
      : Buffer.from(await fs.readFile(path));
    if (!matchesPin(bytes, pin))
      throw new CliConflictError(
        ["index.html"],
        path + " does not match the page integrity. " + restore,
      );
  }

  if (assetPath(page.script) === "/" + scriptPath) {
    const restore = `Restore ${scriptPath} from version control or copy dist/auto.iife.js from the @opencookie-dev/vanilla${loaderRelease(page.pin.trim())} release that supplied it, then run init again.`;
    if (!(await fs.exists(scriptPath)))
      throw new CliConflictError(
        ["index.html"],
        "Missing " + scriptPath + ". " + restore,
      );
    await verify(scriptPath, page.pin, restore);
  }
  if (page.demo && !(await fs.exists("opencookie-demo.js")))
    files.push({ path: "opencookie-demo.js", content: demoScriptAsset });
  const name = page.template;
  const css = "vendor/opencookie/" + name + ".css";
  if (name !== "default" && assetPath(page.href) === "/" + css) {
    const restore = `Restore ${css} from version control or copy templates/${name}.css from the @opencookie-dev/vanilla release matching the link integrity in index.html to ${css}, then run init again.`;
    if (await fs.exists(css)) {
      await verify(css, page.integrity, restore);
    } else {
      const asset = await options.loadVanillaBrowserAsset?.();
      const content = await asset?.loadStylesheet?.(name);
      if (
        content === undefined ||
        !matchesPin(Buffer.from(content), page.integrity)
      )
        throw new Error("Missing " + css + ". " + restore);
      files.push({ path: css, content });
    }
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
