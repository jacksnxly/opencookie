import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { mountOpenCookie } from "./index.js";
import { createTestClient } from "./index.test-helpers.js";

// The template kit: ready designs an installer starts from and then owns. A
// template only restyles; it never changes what the visitor can do, and a
// site's own rules still win over it.

const TEMPLATES = ["soft", "minimal", "panel"] as const;

const packageRoot = new URL("../", import.meta.url);

const template = (name: string): string =>
  readFileSync(new URL(`templates/${name}.css`, packageRoot), "utf8");

/** Every selector of every style rule, @media blocks included. */
function selectors(css: string): readonly string[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//gu, "");
  const found: string[] = [];
  for (const match of body.matchAll(/([^{};]+)\{[^{}]*\}/gu)) {
    for (const selector of (match[1] ?? "").split(",")) {
      const trimmed = selector.trim();
      if (trimmed !== "") found.push(trimmed);
    }
  }
  return found;
}

function plainCorners(css: string): string[] {
  const found: string[] = [];
  for (const [, selector, body] of css
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    if (!body || !selector) continue;
    const radius = /border-radius:\s*([^;]+)/u.exec(body)?.[1];
    if (!radius || /^0(?:px|rem|%)?$/u.test(radius.trim())) continue;
    const shape = /corner-shape:\s*superellipse\(([\d.]+)\)/u.exec(body)?.[1];
    if (!(Number(shape) > 1)) found.push(selector.trim());
  }
  return found;
}

describe("the template kit", () => {
  it.each([
    [
      "minimal",
      "0205b819b98bc084ae4ebe574c22a84b34b486e515561fb3cdd69fd6c7f05fc2",
    ],
    [
      "soft",
      "0c054ac975d820d99d36a2a057a50fc73338fd64f00682b3d7df9d2152090905",
    ],
  ])("keeps %s byte-identical to 0.7.3", (name, digest) => {
    expect(createHash("sha256").update(template(name)).digest("hex")).toBe(
      digest,
    );
  });

  it.each(TEMPLATES)("declares %s tokens at zero specificity", (name) => {
    const css = template(name).replace(/\/\*[\s\S]*?\*\//gu, "");
    expect(css).toContain("--oc-radius:");
    for (const [, selector] of css.matchAll(
      /([^{}]+)\{[^{}]*--oc-[\w-]+\s*:[^{}]*\}/gu,
    )) {
      expect(selector?.trim()).toBe(":where(.oc-root)");
    }
  });

  it("preserves transparent button boundaries, focus, and a scrollable failure notice", () => {
    const css = template("panel");
    expect(css).toContain(".oc-root .oc-btn:focus-visible");
    expect(css).toMatch(/\.oc-root \.oc-notice \{[^}]*max-height:/u);
    expect(css).toMatch(
      /\.oc-root \.oc-btn \{[^}]*border: 1px solid transparent/u,
    );
  });

  it("uses the page accent and contrasts the alert and active thumb", () => {
    const css = template("panel");
    expect(css).not.toContain("--oc-action-pair");
    expect(css).toContain("lab(from var(--oc-accent)");
    expect(css).toMatch(/input:checked::before \{[^}]*background:/u);
    expect(css).toMatch(/\.oc-alert::before \{[^}]*color:/u);
  });
  it("reserves room to scroll to the retry action on short screens", () => {
    expect(template("panel")).toMatch(/\.oc-notice \{[^}]*max-height: max\(/u);
  });

  it("pairs every panel radius with a superellipse, including pseudo-elements", () => {
    const css = template("panel");
    expect(css).toContain("border-radius:");
    expect(plainCorners(css)).toEqual([]);
    expect(
      plainCorners(css + ".oc-root .oc-btn::after { border-radius: 2px; }"),
    ).toEqual([".oc-root .oc-btn::after"]);
  });

  it("gives the panel's buttons the same radius on both axes, 20px at most", () => {
    const css = template("panel");
    const radii = [...css.matchAll(/border-radius:\s*([^;]+);/gu)].map(
      ([, value]) => value ?? "",
    );
    expect(radii.length).toBeGreaterThan(4);
    // A slash with a percentage stretches the corner into a barrel.
    expect(
      radii.filter((value) => /\/|%/u.test(value.replace(/calc\(.*\)/u, ""))),
    ).toEqual([]);
    const button = /\.oc-root \.oc-btn \{([^}]+)\}/u.exec(css)?.[1];
    expect(button).toContain(
      "border-radius: min(var(--oc-radius), var(--oc-button-height) * 0.4, 1.25rem);",
    );
    expect(button).toContain("corner-shape: superellipse(1.5);");
    // The settings rows share the corner of the buttons below them.
    const row = /\.oc-root \.oc-exceptions \{([^}]+)\}/u.exec(css)?.[1];
    expect(row).toContain("border-radius: min(var(--oc-radius), 1.25rem);");
    expect(row).toContain("corner-shape: superellipse(1.5);");
  });

  it("preserves every template import and only the drop-in script as side effects", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("package.json", packageRoot), "utf8"),
    ) as { sideEffects: string[] };
    expect(manifest.sideEffects).toEqual([
      "./dist/auto.iife.js",
      "./templates/*.css",
    ]);
    const shipped = readdirSync(new URL("templates/", packageRoot));
    expect(shipped.sort()).toEqual(
      TEMPLATES.map((name) => name + ".css").sort(),
    );
  });

  it("publishes each template as a CSS file the package exports", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("package.json", packageRoot), "utf8"),
    ) as { exports: Record<string, unknown>; files: string[] };
    expect(manifest.files).toContain("templates");
    expect(manifest.exports["./templates/*"]).toBe("./templates/*");
    for (const name of TEMPLATES) {
      expect(template(name).length).toBeGreaterThan(0);
    }
  });

  it.each(TEMPLATES)(
    "scopes every rule of %s to the banner, so it cannot restyle the site",
    (name) => {
      const found = selectors(template(name));
      expect(found.length).toBeGreaterThan(5);
      for (const selector of found) {
        expect(selector, selector).toMatch(/^(?::where\()?\.oc-root\b/u);
      }
    },
  );

  // A template must not remove a way out or make accepting easier than
  // rejecting; those are behaviour, not design.
  it.each(TEMPLATES)(
    "keeps every control of %s visible and the choices alike",
    (name) => {
      const css = template(name);
      expect(css).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden/u);
      expect(css).not.toMatch(/accept-all|reject-all/u);
      expect(css).not.toMatch(/outline\s*:\s*(?:none|0)\b/u);
    },
  );

  // The close control sits in the bar's top corner. A bar without room above
  // its choices drew it over the settings button.
  it.each(TEMPLATES)(
    "leaves room above the choices of %s for closing",
    (name) => {
      const bar = /\.oc-root \.oc-bar \{([^}]*)\}/u.exec(template(name))?.[1];
      const padding = /padding:\s*([\d.]+)rem/u.exec(bar ?? "")?.[1];
      expect(Number(padding)).toBeGreaterThanOrEqual(1.25);
      if (/inset:\s*auto 0 0/u.test(bar ?? "")) {
        expect(Number(padding)).toBeGreaterThanOrEqual(2);
      }
    },
  );
});

// The class names a site may style are part of OpenCookie's contract: a
// rename breaks this test before it breaks a site's stylesheet.
const STYLING_CLASSES = [
  "oc-root",
  "oc-bar",
  "oc-bar-copy",
  "oc-bar-title",
  "oc-bar-description",
  "oc-bar-actions",
  "oc-actions",
  "oc-btn",
  "oc-btn--choice",
  "oc-btn--dismiss",
  "oc-launcher",
  "oc-panel",
  "oc-meta",
  "oc-title",
  "oc-description",
  "oc-purposes",
  "oc-purpose",
  "oc-btn--save",
  "oc-btn--close",
] as const;

describe("the styling surface", () => {
  it("renders every documented class", async () => {
    const window = new Window({ url: "https://shop.example.test/" });
    const document = window.document as unknown as Document;
    const mount = mountOpenCookie({ client: createTestClient(), document });
    await mount.ready;
    document
      .querySelector<HTMLButtonElement>('[data-oc-action="settings"]')
      ?.click();

    const rendered = new Set(
      Array.from(document.querySelectorAll("[class]")).flatMap((element) =>
        Array.from(element.classList),
      ),
    );
    const missing = STYLING_CLASSES.filter(
      (name) => !rendered.has(name) && name !== "oc-launcher",
    );
    expect(missing).toEqual([]);
    mount.destroy();
    window.close();
  });

  it("names every documented class in the styling guide", () => {
    const guide = readFileSync(
      new URL(
        "../../../apps/docs/src/content/docs/recipes/a11y-i18n-theming.mdx",
        packageRoot,
      ),
      "utf8",
    );
    for (const name of STYLING_CLASSES) {
      expect(guide, name).toContain(`.${name}`);
    }
  });
});
