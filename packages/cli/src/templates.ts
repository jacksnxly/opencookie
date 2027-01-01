import { createHash } from "node:crypto";
import type { VanillaBrowserAsset } from "./init.js";

// scripts/rebind-cdn-sri.mjs refreshes these with the drop-in pin.
const integrity = {
  panel:
    "sha384-G5Yp8Lyw0YpeJM7kirv3NLTTEH8wcsC1S+rJTsrSuo/st4K/bef/xyBBUjnLQguh",
  soft: "sha384-W9xq99HaClY7H0fJhvoGkZWCv/GfnoPa0K/yySl852JA6w7mWtlhC7D3ZepxR1A2",
  minimal:
    "sha384-TLEEZc2ON2JqJuOnOjJt2DsMY1Wa+SeMYRwkroqDiCfZYbilJpQ1WPpRD5GNRgmU",
};

/** The starter look. The default card needs no stylesheet. @public */
export type Template = "panel" | "default" | "soft" | "minimal";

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
  const files = [];
  let href: string;
  let checksum: string;
  if (local) {
    if (!local.loadStylesheet)
      throw new Error("Provide loadStylesheet with the browser bundle for self-hosted templates, or choose default.");
    const content = await local.loadStylesheet(template);
    files.push({ path, content });
    href = "/" + path;
    checksum = `sha384-${createHash("sha384").update(content, "utf8").digest("base64")}`;
  } else {
    href = new URL(`../templates/${template}.css`, source).href;
    checksum = integrity[template];
  }
  const link = `<link rel="stylesheet" href="${href}" integrity="${checksum}" crossorigin="anonymous">`;
  return { files, link };
}
