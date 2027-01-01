import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { VanillaBrowserAsset } from "./init.js";
import type { Template } from "./templates.js";

const requireFromCli = createRequire(
  typeof __filename === "string" ? __filename : import.meta.url,
);

function vanillaPackageEntrypointUrl(entrypoint: string): URL {
  if (isAbsolute(entrypoint)) return pathToFileURL(entrypoint);
  const url = new URL(entrypoint);
  if (url.protocol !== "file:") {
    throw new Error(
      "The installed vanilla package entrypoint must be an absolute path or file URL. Set vanillaPackageEntrypoint to the installed package entry and retry.",
    );
  }
  return url;
}

async function installedText(url: URL): Promise<string> {
  const bytes = await readFile(url);
  const content = bytes.toString("utf8");
  if (!Buffer.from(content, "utf8").equals(bytes)) {
    throw new Error(
      "The installed vanilla browser asset is not valid UTF-8. Reinstall opencookie or run init without --self-host.",
    );
  }
  return content;
}

export function installedStylesheet(
  name: Exclude<Template, "default">,
  entry?: URL,
) {
  // A custom bundle port may supply only JS. Resolve the CSS export directly
  // in that case, without requiring the installed JS entry to be built.
  const url = entry
    ? new URL(`../templates/${name}.css`, entry)
    : pathToFileURL(
        requireFromCli.resolve(`@opencookie-dev/vanilla/templates/${name}.css`),
      );
  return installedText(url);
}

export async function loadInstalledVanillaBrowserAsset(
  entrypoint?: string,
): Promise<VanillaBrowserAsset> {
  const entry = vanillaPackageEntrypointUrl(
    entrypoint ?? requireFromCli.resolve("@opencookie-dev/vanilla"),
  );
  const content = await installedText(new URL("./auto.iife.js", entry));
  return Object.freeze({
    content,
    integrity:
      `sha384-${createHash("sha384").update(content).digest("base64")}` as const,
    loadStylesheet: (name: Exclude<Template, "default">) =>
      installedStylesheet(name, entry),
  });
}
