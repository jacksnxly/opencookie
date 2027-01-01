// The fallback and the browser chrome use the same authored docs palette.
import tokens from "../../docs/src/styles/tokens.css?raw";

const dark = /:root\[data-theme="dark"\]\s*\{([^}]+)\}/u.exec(tokens)?.[1];
const light = /:root\s*\{([^}]+)\}/u.exec(tokens)?.[1];

function pageColor(palette: string | undefined) {
  const color = palette && /--page:\s*(#[\da-f]+);/iu.exec(palette)?.[1];
  if (!color) throw new Error("Missing shared page colour");
  return color;
}

export const themeColors = { light: pageColor(light), dark: pageColor(dark) };
export const systemDarkCss = `@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) {${dark}}
}`;
