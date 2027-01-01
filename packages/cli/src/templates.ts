import { createHash } from "node:crypto";

// scripts/rebind-cdn-sri.mjs refreshes these with the drop-in pin.
const integrity = {
  panel:
    "sha384-Y3VMSX7XVV7Wwo6BrIdqW1Qt83PpRhYjmoraBhas9fqt5t+3XvOwIBrH1c5H1Lpz",
  soft: "sha384-W9xq99HaClY7H0fJhvoGkZWCv/GfnoPa0K/yySl852JA6w7mWtlhC7D3ZepxR1A2",
  minimal:
    "sha384-TLEEZc2ON2JqJuOnOjJt2DsMY1Wa+SeMYRwkroqDiCfZYbilJpQ1WPpRD5GNRgmU",
};

/** The starter look. The default card needs no stylesheet. @public */
export type Template = "panel" | "default" | "soft" | "minimal";

/** Exact installed browser bytes used by plain HTML self-hosting. @public */
export interface VanillaBrowserAsset {
  /** Required for self-hosted templates. Reads CSS beside the bundle. @public */
  readonly loadStylesheet?: (
    name: Exclude<Template, "default">,
  ) => Promise<string>;
  readonly content: string;
  readonly integrity: `sha384-${string}`;
}

export function parseTemplate(value: string | undefined): Template {
  switch (value) {
    case "panel":
    case "default":
    case "soft":
    case "minimal":
      return value;
    default:
      throw new Error("--template expects panel, default, soft or minimal.");
  }
}

export function templateImport(template: Template): string {
  return template === "default"
    ? ""
    : `import "@opencookie-dev/vanilla/templates/${template}.css";`;
}

export async function plainStyle(
  template: Template,
  source: string,
  local?: VanillaBrowserAsset,
) {
  if (template === "default") return { files: [], link: "" };
  const path = `vendor/opencookie/${template}.css`;
  const content = await local?.loadStylesheet?.(template);
  if (local && content === undefined)
    throw new Error(
      "Provide loadStylesheet for self-hosted templates or choose default.",
    );
  const files = content === undefined ? [] : [{ path, content }];
  const href = local
    ? "/" + path
    : new URL(`../templates/${template}.css`, source).href;
  const checksum =
    content === undefined
      ? integrity[template]
      : `sha384-${createHash("sha384").update(content, "utf8").digest("base64")}`;
  const link = `<link rel="stylesheet" href="${href}" integrity="${checksum}" crossorigin="anonymous">`;
  return { files, link };
}
