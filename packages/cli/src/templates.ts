import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

// scripts/rebind-cdn-sri.mjs refreshes these with the drop-in pin.
const integrity = {
  panel:
    "sha384-jOdvfmNVEjoH7/TfDcCUNcFIBQKsdX/+GQsk8ii9+ouF7DkjN6kxnjRZblAVmqBf",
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
  local: boolean,
) {
  if (template === "default") return { files: [], link: "" };
  const path = `vendor/opencookie/${template}.css`;
  const href = local
    ? "/" + path
    : new URL(`../templates/${template}.css`, source).href;
  const link = `<link rel="stylesheet" href="${href}" integrity="${integrity[template]}" crossorigin="anonymous">`;
  if (!local) return { files: [], link };
  const resolve = createRequire(
    typeof __filename === "string" ? __filename : import.meta.url,
  ).resolve;
  const content = await readFile(
    resolve(`@opencookie-dev/vanilla/templates/${template}.css`),
    "utf8",
  );
  const actual =
    "sha384-" + createHash("sha384").update(content).digest("base64");
  if (actual !== integrity[template])
    throw new Error(
      `The installed ${template}.css does not match the pinned integrity.`,
    );
  return { files: [{ path, content }], link };
}
