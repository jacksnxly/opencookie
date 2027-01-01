/* global document, getComputedStyle, innerWidth, innerHeight, scrollX, scrollY, requestAnimationFrame, CSS, MutationObserver, CSSRule, location, Node */
import { AxeBuilder } from "@axe-core/playwright";

export async function inspectBoxes(page) {
  return page.evaluate(() => {
    const issues = [];
    const examples = new Map();
    let failures = 0;
    let roundings = 0;
    const corners = ["top-left", "top-right", "bottom-left", "bottom-right"];
    const sides = ["Top", "Right", "Bottom", "Left"];
    const selector = (e) =>
      e.id
        ? "#" + CSS.escape(e.id)
        : e.localName +
          Array.from(e.classList, (c) => "." + CSS.escape(c)).join("") +
          (e.classList.length
            ? ""
            : ":nth-child(" +
              (Array.from(e.parentNode.children).indexOf(e) + 1) +
              ")");
    function hardShadow(value) {
      return value.split(/,(?![^(]*\))/u).some((shadow) => {
        const [x, y, blur, spread] =
          shadow.match(/-?[\d.]+px/gu)?.map(parseFloat) ?? [];
        return (
          blur === 0 &&
          (x || y || spread > 0) &&
          !/rgba\([^)]*, 0\)/u.test(shadow)
        );
      });
    }
    function nearBlack(value) {
      const channels = value.match(/[\d.]+/gu)?.map(Number);
      return (
        value.startsWith("rgb") &&
        channels.slice(0, 3).every((n) => n <= 48) &&
        channels[3] !== 0
      );
    }
    function check(e, style, pseudo = "", box = null) {
      const name = () => selector(e) + pseudo;
      const width = box?.width ?? parseFloat(style.width);
      const height = box?.height ?? parseFloat(style.height);
      for (const corner of corners) {
        const radius = style.getPropertyValue("border-" + corner + "-radius");
        if (!radius.split(" ").every((part) => parseFloat(part) > 0)) continue;
        roundings++;
        const stretched = `stretched corner ${radius}, ${name()}`;
        // A percentage is a different length on each axis unless the box is square.
        const uneven =
          new Set(radius.split(" ")).size > 1 ||
          (radius.includes("%") && Math.abs(width - height) > 0.75);
        if (uneven && !issues.includes(stretched)) issues.push(stretched);
        const shape = style.getPropertyValue("corner-" + corner + "-shape");
        const k = shape.match(/^superellipse\(([\d.]+|infinity)\)$/u)?.[1];
        if (k !== "infinity" && !(Number(k) > 1)) {
          failures++;
          if (examples.size < 5 && !examples.has(name()))
            examples.set(name(), corner + " " + (shape || "unknown"));
        }
      }
      if (
        style.boxShadow !== "none" &&
        hardShadow(style.boxShadow) &&
        sides.some(
          (side) =>
            parseFloat(style["border" + side + "Width"]) >= 2 &&
            nearBlack(style["border" + side + "Color"]),
        )
      )
        issues.push("old black border and hard shadow, " + name());
    }
    let widest = document.documentElement,
      right = 0;
    const overflow = document.documentElement.scrollWidth > innerWidth;
    for (const e of document.querySelectorAll("*")) {
      if (
        !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue;
      const style = getComputedStyle(e);
      if (e.matches("main,body")) {
        const tiled =
          style.backgroundRepeat.includes("repeat") &&
          style.backgroundSize !== "auto" &&
          style.backgroundImage.includes("linear-gradient");
        if (tiled || /repeating-.*gradient/u.test(style.backgroundImage))
          issues.push("old repeating gradient, " + selector(e));
      }
      const box = e.getBoundingClientRect();
      if (box.width && box.height) check(e, style, "", box);
      // The start page's example looks may bring their own corner.
      if (
        e.matches("button,select,.docs-button,.toggle") &&
        !e.closest(".window-look") &&
        box.height
      ) {
        const wanted = Math.min(20, box.height * 0.4);
        const radii = corners.map((corner) =>
          parseFloat(style.getPropertyValue("border-" + corner + "-radius")),
        );
        if (
          radii.some((radius) => Math.abs(radius - wanted) > 0.75) ||
          style.cornerShape !== "superellipse(1.5)"
        )
          issues.push(
            `button corner ${style.borderRadius} ${style.cornerShape} should be ${wanted.toFixed(1)}px superellipse(1.5), ${selector(e)}`,
          );
      }
      for (const pseudo of ["::before", "::after", "::backdrop"]) {
        if (pseudo === "::backdrop" && !e.matches("dialog[open]")) continue;
        const s = getComputedStyle(e, pseudo);
        if (
          s.display === "none" ||
          s.visibility !== "visible" ||
          s.opacity === "0" ||
          s.content === "none" ||
          ((!s.content || s.content === "normal") && pseudo !== "::backdrop")
        )
          continue;
        check(e, s, pseudo);
      }
      if (overflow && box.right > right) {
        let parent = e.parentElement;
        while (
          parent &&
          parent !== document.body &&
          getComputedStyle(parent).overflowX === "visible"
        )
          parent = parent.parentElement;
        if (!parent || parent === document.body) {
          widest = e;
          right = box.right;
        }
      }
    }
    if (overflow)
      issues.push(
        "width document " +
          document.documentElement.scrollWidth +
          "px, " +
          selector(widest),
      );
    if (failures)
      issues.push(
        "rounding " +
          failures +
          " of " +
          roundings +
          " corners fail G2, " +
          [...examples]
            .map(([name, detail]) => name + " (" + detail + ")")
            .join(", "),
      );
    return { roundings, issues };
  });
}

export async function axe(page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags([
      "wcag2a",
      "wcag2aa",
      "wcag21a",
      "wcag21aa",
      "wcag22a",
      "wcag22aa",
    ])
    .analyze();
  return violations.flatMap((v) =>
    v.nodes.map(
      (n) =>
        "axe " +
        v.id +
        " " +
        (n.failureSummary ?? v.help) +
        ", " +
        n.target.join(" "),
    ),
  );
}

export async function column(page) {
  return page.evaluate(() => {
    const issues = [];
    const panel = document.querySelector("[data-title-panel]");
    const text = document.querySelector("[data-column]");
    for (const [selector, el] of [
      ["[data-title-panel]", panel],
      ["[data-column]", text],
    ]) {
      const width = el?.getBoundingClientRect().width;
      if (!width || Math.abs(width - 800) > 1)
        issues.push(
          "column expected 800px, got " +
            (width ?? "missing") +
            ", " +
            selector,
        );
    }
    if (
      text &&
      panel &&
      Math.abs(
        panel.getBoundingClientRect().left - text.getBoundingClientRect().left,
      ) > 1
    )
      issues.push("column left edges differ, [data-column]");
    if (text) {
      const size = getComputedStyle(text.querySelector("p") ?? text).fontSize;
      if (size !== "17px")
        issues.push(
          "column expected 17px text, got " + size + ", [data-column]",
        );
    }
    return issues;
  });
}

export async function playgroundGuide(page) {
  return page.evaluate(() => {
    const issues = [];
    const sidebar = document.querySelector(".sidebar-pane .guide-sidebar");
    const current = sidebar?.querySelector('a[aria-current="page"]');
    const note = document.querySelector(".starlight-aside--note");
    const palette = document.createElement("span");
    document.body.append(palette);
    const expectedColor = (token) => {
      palette.style.color = `var(${token})`;
      return getComputedStyle(palette).color;
    };
    if (!current) {
      issues.push("missing active guide list link, .guide-sidebar");
    } else {
      const style = getComputedStyle(current);
      if (
        style.backgroundColor !== expectedColor("--sky") ||
        style.cornerShape !== "superellipse(1.5)"
      )
        issues.push(
          "active guide link needs the sky marker with the button corner, .guide-sidebar",
        );
    }
    if (!note) {
      issues.push("missing guide note, .starlight-aside--note");
    } else {
      const style = getComputedStyle(note);
      if (
        style.backgroundColor !== expectedColor("--panel") ||
        style.cornerShape !== "superellipse(1.6)" ||
        style.borderInlineStartWidth !== "0px"
      )
        issues.push("guide note needs the plain panel, .starlight-aside--note");
    }
    palette.remove();
    return issues;
  });
}

export async function type(page) {
  const issues = await page.evaluate(async () => {
    await document.fonts.ready;
    const errors = [];
    // A data URI or a local() fallback can pass both FontFaceSet checks.
    if (!document.querySelector("code"))
      await document.fonts.load('16px "Geist Mono"');
    const hosted = new Set();
    const resources = new Set(
      performance.getEntriesByType("resource").map((entry) => entry.name),
    );
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (rule.type !== CSSRule.FONT_FACE_RULE) continue;
        const family = rule.style.fontFamily.replaceAll(/['"]/gu, "");
        const src = rule.style.getPropertyValue("src");
        for (const match of src.matchAll(/url\(["']?([^"')]+)["']?\)/gu)) {
          const url = new URL(match[1], sheet.href ?? document.baseURI);
          if (url.origin === location.origin && resources.has(url.href))
            hosted.add(family);
        }
      }
    }
    for (const [selector, name] of [
      ["h1", "Host Grotesk"],
      ["code", "Geist Mono"],
    ]) {
      const elements = document.querySelectorAll(selector);
      if (!elements.length && selector === "h1")
        errors.push("type missing heading, h1");
      for (const el of elements) {
        const family = getComputedStyle(el).fontFamily;
        if (family.split(",")[0].replaceAll(/['"]/gu, "").trim() !== name) {
          errors.push(
            "type expected " + name + ", got " + family + ", " + selector,
          );
          break;
        }
      }
      // check() also returns true for an undeclared face.
      const spec = '16px "' + name + '"';
      if (!hosted.has(name))
        errors.push("type missing served font " + name + ", " + selector);
      if (
        !document.fonts.check(spec, "Aa") ||
        ![...document.fonts].some(
          (face) =>
            face.family.replaceAll(/['"]/gu, "") === name &&
            face.status === "loaded",
        )
      )
        errors.push("type unloaded " + name + ", " + selector);
    }
    return errors;
  });
  for (const slug of ["host-grotesk", "geist-mono"]) {
    const url = "/fonts/OFL-" + slug + ".txt";
    const response = await page.request.get(new URL(url, page.url()).href, {
      maxRedirects: 0,
    });
    if (
      response.status() !== 200 ||
      !(await response.text()).includes("SIL OPEN FONT LICENSE")
    )
      issues.push("type missing SIL OPEN FONT LICENSE, " + url);
  }
  return issues;
}

export const choice = (page, accept) =>
  page.getByRole("button", {
    name: accept ? "Accept all" : "Reject all",
    exact: true,
  });

export async function buttons(page) {
  const styles = [];
  for (const accept of [false, true]) {
    const button = choice(page, accept);
    if (!(await button.isVisible()))
      return [
        "buttons missing choice, " + (accept ? "Accept all" : "Reject all"),
      ];
    styles.push(
      await button.evaluate((e) => {
        const s = getComputedStyle(e),
          { width, height } = e.getBoundingClientRect();
        const props = [
          "font-family",
          "font-size",
          "font-weight",
          "color",
          "background-color",
          "background-image",
          "box-shadow",
          ...Array.from(s).filter((k) =>
            /^border-(top|bottom|left|right)|^corner-/u.test(k),
          ),
        ];
        return {
          width,
          height,
          ...Object.fromEntries(props.map((k) => [k, s.getPropertyValue(k)])),
        };
      }),
    );
  }
  return Object.keys(styles[0])
    .filter((k) => styles[0][k] !== styles[1][k])
    .map(
      (k) =>
        "buttons " +
        k +
        " differs (" +
        styles[0][k] +
        " vs " +
        styles[1][k] +
        "), Reject all / Accept all",
    );
}

export async function motion(page, film) {
  const issues = [];
  if (film) {
    const read = () =>
      page
        .locator("canvas")
        .evaluateAll((nodes) => nodes.map((c) => c.toDataURL()));
    const first = await read();
    // Let delayed repaints run while the reduced-motion film is being observed.
    await page.waitForTimeout(300);
    if (!first.length || JSON.stringify(first) !== JSON.stringify(await read()))
      issues.push("motion missing or moving film, canvas");
  }
  const cssIssues = await page.evaluate(() => {
    const errors = [];
    for (const a of document.getAnimations()) {
      if (
        a.playState === "running" &&
        (!("transitionProperty" in a) ||
          a.effect.getComputedTiming().duration > 10)
      )
        errors.push("motion running animation, " + a.effect.target.localName);
    }
    for (const e of document.querySelectorAll("*")) {
      for (const pseudo of [null, "::before", "::after"]) {
        const s = getComputedStyle(e, pseudo);
        if (
          s.transitionProperty !== "none" &&
          s.transitionDuration.split(",").some((t) => parseFloat(t) > 0.01)
        )
          errors.push(
            "motion transition " +
              s.transitionDuration +
              ", " +
              e.localName +
              (pseudo ?? ""),
          );
      }
    }
    return errors;
  });
  return [...issues, ...cssIssues];
}

export async function stage(page, selector = "[data-stage]") {
  return page.evaluate((selector) => {
    const rect = document.querySelector(selector)?.getBoundingClientRect();
    return (
      rect && {
        height: rect.height,
        left: rect.left + scrollX,
        top: rect.top + scrollY,
        scrollY,
      }
    );
  }, selector);
}

export async function jump(
  page,
  before,
  compact = false,
  selector = "[data-stage]",
) {
  const after = await stage(page, selector);
  if (!before?.height || !after?.height)
    return ["jump missing box, " + selector];
  const issues = Object.keys(before)
    .filter((key) => !compact || key !== "height")
    .filter(
      (key) => Math.abs(before[key] - after[key]) > (key === "scrollY" ? 0 : 1),
    )
    .map(
      (key) =>
        "jump " +
        key +
        " " +
        before[key] +
        " to " +
        after[key] +
        ", " +
        selector,
    );
  if (compact && after.height >= before.height - 1)
    issues.push("the answered stage did not shrink, [data-stage]");
  if (
    compact &&
    page.viewportSize()?.width === 390 &&
    !(await page
      .locator('[data-demo="video"]')
      .evaluate((tile) => tile.getBoundingClientRect().top < innerHeight))
  )
    issues.push('video below the first screen, [data-demo="video"]');
  return issues;
}

export async function returningStage(page, answered, early) {
  const restored = await stage(page);
  const cls = await page.evaluate(() => globalThis.lookCLS);
  return restored &&
    answered &&
    early &&
    Math.abs(early.height - restored.height) <= 1 &&
    Math.abs(restored.height - answered.height) <= 1 &&
    cls < 0.02
    ? []
    : ["returning visitor stage shifted, [data-stage]"];
}

export async function captureStageBeforeRuntime(
  page,
  navigate,
  { section = ".start-section", settleFonts = true } = {},
) {
  let early;
  await page.route(
    /\/_astro\/(?:index|DemoStage)\.astro_astro_type_script[^/]*\.js$/u,
    async (route) => {
      try {
        await page.locator(section).first().waitFor({ state: "attached" });
        if (settleFonts) await idle(page);
        early = await stage(page);
      } finally {
        await route.continue();
      }
    },
    { times: 1 },
  );
  await navigate();
  return early;
}

export async function invalidStoredChoice(page, initial, early) {
  const issues = [];
  const settled = await stage(page);
  if (
    !early ||
    !initial ||
    !settled ||
    Math.abs(initial.height - early.height) > 1 ||
    Math.abs(early.height - settled.height) > 1
  )
    issues.push("invalid stored choice shifted, [data-stage]");
  if (!(await choice(page, true).isVisible()))
    issues.push("invalid stored choice did not reopen the window");
  return issues;
}

export async function decisionCopy(page, expected) {
  const live = page.locator("[data-decision-status][role=status]");
  // The line follows the last panel, so a busy machine can read it too early.
  await live
    .filter({ hasText: expected })
    .waitFor({ state: "attached", timeout: 2000 })
    .catch(() => {});
  if (
    (await live.count()) !== 1 ||
    (await live.textContent())?.trim() !== expected
  )
    return ["expected " + expected + ", [data-decision-status]"];
  return (await page
    .locator(".demo-score[role=status], .demo-score[aria-live]")
    .count()) === 0
    ? []
    : ["demo count duplicates the decision announcement, .demo-score"];
}

export async function lateDemoFailures(page, files) {
  const paths = new Set(files.map(({ path }) => path));
  if (paths.size !== 4) return ["late demo failures need four demo files"];
  const pattern = "**/demo/*.js";
  const failure = Promise.withResolvers();
  const failLate = async (route) => {
    await failure.promise;
    await route.abort("failed");
  };
  await page.route(pattern, failLate);
  try {
    const early = await captureStageBeforeRuntime(page, async () => {
      await Promise.all([
        ...[...paths].map((path) =>
          page.waitForRequest(
            (request) => new URL(request.url()).pathname === path,
          ),
        ),
        page.reload({ waitUntil: "domcontentloaded" }),
      ]);
    });
    await idle(page);
    const before = await stage(page);
    const video = '[data-demo="video"]';
    const videoBefore = await stage(page, video);
    const issues = await decisionCopy(page, "");
    failure.resolve();
    await page.waitForFunction(() =>
      document.querySelector("[data-decision-status]")?.textContent?.trim(),
    );
    await idle(page);
    issues.push(
      ...(await decisionCopy(page, "You said yes. 4 could not load.")),
      ...(await returningStage(page, before, early)),
      ...(await jump(page, before)),
      ...(await jump(page, videoBefore, false, video)),
    );
    const lines = await page
      .locator("[data-decision-status]")
      .evaluate((node) => {
        const text = document.createRange();
        text.selectNodeContents(node);
        return text.getClientRects().length;
      });
    if (lines !== 1)
      issues.push(
        "late demo failure copy should fit one line, [data-decision-status]",
      );
    return issues;
  } finally {
    failure.resolve();
    await page.unroute(pattern, failLate);
  }
}

export async function watch(page, mode, origin, issues) {
  const files = [];
  const hosts = new Set();
  const context = page.context();
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== origin) {
      hosts.add(url.host);
      return route.abort();
    }
    return route.continue();
  });
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== origin)
      hosts.add(url.host);
    if (url.pathname.startsWith("/demo/"))
      files.push({ path: url.pathname, request });
  });
  await page.addInitScript((theme) => {
    performance.setResourceTimingBufferSize(2000);
    localStorage.setItem("starlight-theme", theme);
    const apply = () => (document.documentElement.dataset.theme = theme);
    if (document.documentElement) apply();
    else {
      const observer = new MutationObserver(() => {
        if (document.documentElement) {
          apply();
          observer.disconnect();
        }
      });
      observer.observe(document, { childList: true });
    }
    let start = 0,
      last = 0,
      score = 0;
    globalThis.lookCLS = 0;
    globalThis.lookWindowTextEdits = 0;
    new MutationObserver((mutations) => {
      for (const { target } of mutations) {
        const element =
          target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
        if (element?.closest("[data-oc-root] :is(.oc-meta, legend)"))
          globalThis.lookWindowTextEdits++;
      }
    }).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.hadRecentInput) continue;
        if (entry.startTime - last >= 1000 || entry.startTime - start >= 5000) {
          score = 0;
          start = entry.startTime;
        }
        last = entry.startTime;
        score += entry.value;
        globalThis.lookCLS = Math.max(globalThis.lookCLS, score);
      }
    }).observe({ type: "layout-shift", buffered: true });
  }, mode);
  return {
    files,
    report() {
      for (const host of hosts) issues.push("hosts external request, " + host);
    },
  };
}

export async function idle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
}

export async function demo(page, files, running, label) {
  const issues = [];
  const expected = running ? "running" : "asleep";
  if (running) {
    // The scripts can finish after the document is idle. Check the artwork
    // state, and keep the per-demo diagnostics if it never arrives.
    await page
      .waitForFunction(
        () =>
          document.querySelectorAll(
            '[data-stage] [data-demo][data-state="running"]',
          ).length === 4,
        undefined,
        { timeout: 2000 },
      )
      .catch(() => undefined);
  }
  for (const name of ["video", "map", "statistics", "marketing"]) {
    const selector = '[data-demo="' + name + '"]';
    const state = await page
      .locator(selector)
      .evaluateAll((items) => items.map((e) => e.dataset.state).join());
    if (state !== expected)
      issues.push(
        "demo " +
          label +
          " expected " +
          expected +
          " got " +
          (state || "missing") +
          ", " +
          selector,
      );
  }
  if (!running && files.length)
    issues.push(
      "demo " +
        label +
        " expected zero requests, " +
        files.map((f) => f.path).join(", "),
    );
  if (running) {
    if (new Set(files.map((f) => f.path)).size !== 4)
      issues.push(
        "demo " +
          label +
          " expected four files, " +
          (files.map((f) => f.path).join(", ") || "/demo/"),
      );
    for (const { path, request } of files) {
      const status = (await request.response())?.status();
      if (status !== 200)
        issues.push(
          "demo " + label + " HTTP " + (status ?? "failed") + ", " + path,
        );
    }
    if (
      label.endsWith("reload") &&
      ((await choice(page, true).isVisible()) ||
        (await choice(page, false).isVisible()))
    )
      issues.push("demo " + label + " asking again, Accept all");
  }
  return issues;
}

export async function outline(page) {
  return page.evaluate(() => {
    const e = document.activeElement,
      s = getComputedStyle(e);
    return (
      e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      parseFloat(s.outlineWidth) > 0 &&
      s.outlineStyle !== "none" &&
      !s.outlineColor.endsWith(", 0)") &&
      // A ring with a gap stands on the page, not on the control itself.
      (parseFloat(s.outlineOffset) > 0 || s.outlineColor !== s.backgroundColor)
    );
  });
}

export async function tabOrder(page, inspectStop) {
  // The runtime puts the focus into its window when it opens. Nothing else may
  // take it. The order itself is judged from the top of the page.
  const issues = await page.evaluate(() => {
    const e = document.activeElement;
    const allowed = e === document.body || e.closest("[data-window]");
    document.body.tabIndex = -1;
    document.body.focus();
    return allowed ? [] : ["keyboard focus outside the window, " + e.localName];
  });
  const headers = await page
    .locator("header a[href]:visible")
    .evaluateAll((links) => links.filter((e) => e.tabIndex >= 0).length);
  let reached = 0,
    rejected = false,
    accepted = false;
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    const target = await page.evaluate(() => {
      const e = document.activeElement;
      if (e === document.body) return "body";
      if (e.matches('a[href^="#"]') && /skip/iu.test(e.textContent))
        return "skip";
      if (e.matches("header a")) return "header";
      if (e.matches("button")) return e.textContent.trim();
      return e.localName;
    });
    if (i === 0 && target !== "skip")
      issues.push("keyboard first Tab misses skip link, " + target);
    if (target === "body" || (i > 0 && target === "skip")) {
      if (accepted) return issues;
      break;
    }
    if (inspectStop) {
      const issue = await inspectStop(page);
      if (issue) issues.push(issue);
    }
    if (
      ["skip", "header", "Reject all", "Accept all"].includes(target) &&
      !(await outline(page))
    )
      issues.push("keyboard missing visible outline, " + target);
    if (target === "header") reached++;
    if (target === "Reject all") {
      if (reached < headers || !headers)
        issues.push(
          "keyboard header links before Reject " +
            reached +
            "/" +
            headers +
            ", header",
        );
      rejected = true;
    }
    if (target === "Accept all") {
      if (!rejected) issues.push("keyboard wrong order, Accept all");
      accepted = true;
      if (!inspectStop) return issues;
    }
  }
  return [
    ...issues,
    accepted
      ? "keyboard Tab did not reach the end of the page"
      : "keyboard Tab misses choices, Reject all / Accept all",
  ];
}

export async function rejectByKey(page) {
  const reject = choice(page, false);
  for (let i = 0; i < 60; i++) {
    if (await reject.evaluate((e) => e === document.activeElement)) {
      await page.keyboard.press("Enter");
      await idle(page);
      return (await page.evaluate(
        () => document.activeElement === document.body,
      ))
        ? ["keyboard Enter lost focus, Reject all"]
        : [];
    }
    await page.keyboard.press("Shift+Tab");
  }
  return ["keyboard focus missed, Reject all"];
}

export async function search(page, shortcut, inspect) {
  const button = page.locator("[data-search-button]:visible").first();
  if (shortcut) await page.keyboard.press("/");
  else await button.click();
  const input = page
    .locator(
      'input:is([type="search"],[type="text"],[role="searchbox"]):visible',
    )
    .first();
  if (shortcut && !(await input.isVisible()))
    await page.keyboard.press("Control+k");
  await input.waitFor();
  const issues = [];
  if (!(await input.evaluate((e) => e === document.activeElement)))
    issues.push("keyboard search lacks focus, input");
  if (inspect) await inspect("search");
  await input.fill("Nuxt");
  const links = page
    .locator('dialog[open], [role="dialog"]:visible, [role="search"]:visible')
    .getByRole("link", { name: /nuxt/iu });
  if (
    !(await links
      .first()
      .waitFor({ timeout: 3000 })
      .then(
        () => true,
        () => false,
      ))
  )
    issues.push("keyboard missing Nuxt result, [data-search-button]");
  if (inspect) {
    // A common word has more results than the first five.
    await input.fill("consent");
    if (
      await page
        .getByRole("button", { name: /load more/iu })
        .waitFor({ timeout: 3000 })
        .then(
          () => true,
          () => false,
        )
    )
      await inspect("search results");
    else issues.push("search lacks its Load more button, [data-search-button]");
  }
  await page.keyboard.press("Escape");
  await input.waitFor({ state: "hidden" });
  if (!(await button.evaluate((e) => e === document.activeElement)))
    issues.push("keyboard search focus return, [data-search-button]");
  return issues;
}

export async function menu(page, inspect) {
  const button = page.locator("[data-menu-button]");
  const panel = page.locator("[data-menu]");
  if (!(await button.isVisible()))
    return ["keyboard missing menu, [data-menu-button]"];
  await button.click();
  await panel.waitFor();
  await inspect("menu");
  const issues = [];
  const links = panel.getByRole("link");
  for (const name of ["Guides", "Recipes", "Reference", "GitHub"]) {
    if (
      !(await panel
        .getByRole("link", { name, exact: true })
        .first()
        .isVisible())
    )
      issues.push("keyboard missing " + name + ", [data-menu]");
  }
  if ((await links.filter({ visible: true }).count()) <= 4)
    issues.push("keyboard missing page list, [data-menu]");
  const count = await panel
    .locator("a,button,input,select,textarea,[tabindex]")
    .count();
  for (let i = 0; i <= count; i++) {
    await page.keyboard.press("Tab");
    if (!(await panel.evaluate((e) => e.contains(document.activeElement)))) {
      issues.push("keyboard Tab escaped, [data-menu]");
      break;
    }
  }
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  return issues;
}

export async function settings(page, inspect, withdraw = false) {
  const open = page
    .locator(
      '[data-oc-action="settings"]:visible,[data-oc-action="open"]:visible,[data-oc-open-preferences]:visible',
    )
    .or(page.getByRole("button", { name: /settings|preferences/iu }))
    .first();
  if (!(await open.isVisible()))
    return ["keyboard missing settings, [data-oc-action=settings]"];
  await open.click();
  const dialog = page.getByRole("dialog").first();
  await dialog.waitFor();
  if (inspect) await inspect("settings");
  if (withdraw)
    await dialog
      .locator('[data-oc-action="withdraw"],[data-oc-action="reject-all"]')
      .or(
        dialog.getByRole("button", {
          name: /withdraw|reject all|refuse all/iu,
        }),
      )
      .first()
      .click();
  else await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  return [];
}

export async function settingsCopy(page) {
  const dialog = page.locator(".oc-panel[open]");
  const labels = await dialog
    .getByText("Privacy choices", { exact: true })
    .filter({ visible: true })
    .count();
  const edits = await page.evaluate(() => globalThis.lookWindowTextEdits);
  return labels === 1 &&
    edits === 0 &&
    !(await dialog.locator(".oc-meta").isVisible())
    ? []
    : ["expected Privacy choices visible only above the toggles, .oc-panel"];
}

export async function settingsCorner(page) {
  const { card, dialog, save, answer, rows } = await page.evaluate(() => {
    const corners = (selector) =>
      [...document.querySelectorAll(selector)].map((element) => {
        const style = getComputedStyle(element);
        return {
          radius: style.borderRadius,
          shape: style.getPropertyValue("corner-shape"),
        };
      });
    const corner = (selector) => corners(selector)[0];
    return {
      card: corner(".demo-consent"),
      dialog: corner(".oc-panel[open]"),
      save: corner(".oc-panel[open] .oc-btn"),
      answer: corner(".oc-bar .oc-btn:not(.oc-btn--dismiss)"),
      rows: corners(".oc-panel[open] .oc-purpose:not(.oc-category)"),
    };
  });
  if (!card || !dialog || !save || !answer || !rows.length)
    return [
      "settings corner needs the dialog with its rows, the .demo-consent card and the buttons of both",
    ];
  const issues = [];
  if (dialog.radius !== card.radius)
    issues.push(
      `settings dialog radius ${dialog.radius} should match the card radius ${card.radius}, .oc-panel`,
    );
  if (dialog.shape !== card.shape)
    issues.push(
      `settings dialog shape ${dialog.shape} should match the card shape ${card.shape}, .oc-panel`,
    );
  if (save.shape !== answer.shape || save.radius !== answer.radius)
    issues.push(
      `settings buttons ${save.radius} ${save.shape} should have the same corner as the answers ${answer.radius} ${answer.shape}, .oc-panel .oc-btn`,
    );
  const row = rows.find(
    ({ radius, shape }) => shape !== save.shape || radius !== save.radius,
  );
  if (row)
    issues.push(
      `settings rows ${row.radius} ${row.shape} should have the same corner as the buttons ${save.radius} ${save.shape}, .oc-panel .oc-purpose`,
    );
  return issues;
}
