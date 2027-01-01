/* global document, getComputedStyle, matchMedia, requestAnimationFrame */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tabOrder } from "./verify-docs-look-lib.mjs";

const require = createRequire(
  new URL("../apps/docs/package.json", import.meta.url),
);

export async function verifyFocusOrder(page) {
  const remaining = await page.evaluateHandle(() => {
    const native = "a[href], button, input, select, textarea, summary";
    return new Set(
      [...document.querySelectorAll(native + ", [tabindex]")].filter(
        (control) =>
          (control.matches(native) || control.tabIndex >= 0) &&
          !control.matches(":disabled") &&
          !control.closest("[inert]") &&
          control.getClientRects().length > 0 &&
          control.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          }),
      ),
    );
  });
  try {
    const issues = await tabOrder(page, async () => {
      await remaining.evaluate((controls) =>
        controls.delete(document.activeElement),
      );
      const { label, ratio } = await focusContrast(page);
      return ratio < 3
        ? `Focus contrast ${ratio.toFixed(2)}:1 on ${label}`
        : undefined;
    });
    const missed = await remaining.evaluate((controls) =>
      [...controls].map((control) => {
        const label =
          control.getAttribute("aria-label") ||
          control.labels?.[0]?.textContent.trim() ||
          control.textContent.trim().slice(0, 60) ||
          control.id ||
          control.name ||
          "(unnamed)";
        return `${control.localName}: ${label}`;
      }),
    );
    return [
      ...issues,
      ...missed.map((control) => `Keyboard walk missed ${control}`),
    ];
  } finally {
    await remaining.dispose();
  }
}

async function focusContrast(page) {
  return page.evaluate(async () => {
    const focused = document.activeElement;
    const seam = focused
      .closest("[data-comparison]")
      ?.querySelector(".cinema-seam > span");
    const ring = seam ?? focused;
    // The demo's reduced-motion rule still allows a .01ms CSS transition.
    if (parseFloat(getComputedStyle(ring).transitionDuration) > 0) {
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }
    const style = getComputedStyle(ring);
    const label =
      focused.getAttribute("aria-label") ||
      focused.labels?.[0]?.querySelector(".theme-label")?.textContent.trim() ||
      focused.textContent.trim().slice(0, 60) ||
      focused.localName;
    if (style.outlineStyle === "none" || parseFloat(style.outlineWidth) === 0)
      return { label, ratio: 0 };

    const ctx = document.createElement("canvas").getContext("2d");
    const pixels = (value) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const outline = pixels(style.outlineColor);
    const layers = [];
    // An inset ring is drawn on the control. An outset ring is on its surround.
    const inset =
      parseFloat(style.outlineOffset) <= -parseFloat(style.outlineWidth);
    for (
      let node = inset ? ring : ring.parentElement;
      node;
      node = node.parentElement
    ) {
      const color = pixels(getComputedStyle(node).backgroundColor);
      layers.unshift(color);
      if (color[3] === 255) break;
    }
    const over = (base, top) =>
      base.map(
        (value, i) => value * (1 - top[3] / 255) + (top[i] * top[3]) / 255,
      );
    const surface = layers.reduce(over, [255, 255, 255]);
    const luminance = (color) => {
      const linear = color.map((value) => {
        const channel = value / 255;
        return channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };
    const a = luminance(surface);
    const b = luminance(over(surface, outline));
    return {
      label,
      ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
    };
  });
}

export async function verifyPaintedSquares(page) {
  const panel = page.locator(".test-field");
  const geometry = await panel.evaluate((element) => {
    const svg = element.querySelector(".test-squares");
    const bounds = element.getBoundingClientRect();
    const rect = svg.getBoundingClientRect();
    const style = getComputedStyle(element);
    const count = Number(
      element
        .querySelector('[data-fact="unit-tests"]')
        .textContent.replaceAll(",", ""),
    );
    const columns = svg.viewBox.baseVal.width / 10;
    return {
      left: rect.left - Math.floor(bounds.left),
      top: rect.top - Math.floor(bounds.top),
      scale: rect.width / svg.viewBox.baseVal.width,
      columns,
      count,
      ink: style.color.match(/\d+/gu).slice(0, 3).map(Number),
      paper: style.backgroundColor.match(/\d+/gu).slice(0, 3).map(Number),
    };
  });
  const image = await panel.screenshot();
  const { data, info } = await require("sharp")(image)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { left, top, scale, columns, count, ink, paper } = geometry;
  for (const index of [0, Math.floor(count / 2), count - 1, count]) {
    // A full last row has only the last tile's right-hand gap to sample.
    const lastRowFull = index === count && count % columns === 0;
    const column = lastRowFull ? columns - 1 : index % columns;
    const row = Math.floor((lastRowFull ? index - 1 : index) / columns);
    const x = Math.floor(
      left + (column * 10 + (lastRowFull ? 8.5 : 3.5)) * scale,
    );
    const y = Math.floor(top + (row * 10 + 3.5) * scale);
    const pixel = [
      ...data.subarray(
        (y * info.width + x) * info.channels,
        (y * info.width + x) * info.channels + 3,
      ),
    ];
    assert.equal(pixel.length, 3, `Missing grid pixel for square ${index + 1}`);
    const distance = (color) =>
      color.reduce((sum, channel, i) => sum + (channel - pixel[i]) ** 2, 0);
    assert.ok(
      index < count
        ? distance(ink) < distance(paper)
        : distance(paper) < distance(ink),
      `Square ${index + 1} must be ${index < count ? "painted" : "empty"}`,
    );
  }
}

export async function verifySystemTheme(page, mode) {
  const result = await page.evaluate(() => {
    const colors = [...document.querySelectorAll('meta[name="theme-color"]')];
    const current = colors.find(
      (meta) => !meta.media || matchMedia(meta.media).matches,
    );
    const convert = document.createElement("span");
    convert.style.color = current?.content ?? "";
    document.body.append(convert);
    const value = getComputedStyle(convert).color;
    convert.remove();
    return {
      content: current?.content,
      expected: value,
      actual: getComputedStyle(document.body).backgroundColor,
      scheme: getComputedStyle(document.documentElement).colorScheme,
    };
  });
  assert.equal(result.scheme, mode, "System colour scheme without JavaScript");
  assert.equal(
    result.actual,
    result.expected,
    "Theme-color must describe the rendered page",
  );
  assert.ok(result.content, "Missing matching theme-color");
}
