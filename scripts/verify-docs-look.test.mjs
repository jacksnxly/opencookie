import assert from "node:assert/strict";
import {
  glob,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";

import { chromium } from "@playwright/test";
import * as check from "./verify-docs-look-lib.mjs";
import {
  auditBuiltRoutes,
  runLook,
  serve,
  visit,
} from "./verify-docs-look.mjs";

const dist = await mkdtemp(path.join(import.meta.dirname, ".look-"));
let browser, server;

before(async () => {
  // Alias the same local font under both names to exercise actual font requests.
  const [font] = await Array.fromAsync(
    glob(
      "node_modules/.pnpm/playwright-core@*/node_modules/playwright-core/lib/vite/traceViewer/*.ttf",
      { cwd: path.dirname(import.meta.dirname) },
    ),
  );
  await writeFile(
    path.join(dist, "face.ttf"),
    await readFile(path.resolve(import.meta.dirname, "..", font)),
  );
  await mkdir(path.join(dist, "fonts"));
  for (const name of ["host-grotesk", "geist-mono"])
    await writeFile(
      path.join(dist, "fonts", "OFL-" + name + ".txt"),
      "SIL OPEN FONT LICENSE",
    );
  await mkdir(path.join(dist, "demo"));
  for (const name of demos)
    await writeFile(path.join(dist, "demo", name + ".js"), "");
  await Promise.all(
    ["getting-started/nuxt", "getting-started/plain-html", "_astro"].map(
      (directory) => mkdir(path.join(dist, directory), { recursive: true }),
    ),
  );
  await writeFile(
    path.join(dist, "_astro/index.astro_astro_type_script.fixture.js"),
    "export {};",
  );
  await writeFile(path.join(dist, "404.html"), fixture(""));
  server = await serve(dist);
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
  await rm(dist, { recursive: true, force: true });
});

const demos = ["video", "map", "statistics", "marketing"];
function fixture(fault) {
  return `<!doctype html><html lang="en"><title>Guide</title>
<meta name="viewport" content="width=device-width">
<style>
@font-face{font-family:"Host Grotesk";src:url(/face.ttf)}
@font-face{font-family:"Geist Mono";src:url(/face.ttf?mono)}
h1{font-family:"Host Grotesk"}
code{font-family:"Geist Mono"}
[data-column],[data-title-panel]{width:min(800px,100%);font-size:17px}
[data-stage]{height:160px}
[data-demo]{height:1px}
[data-decision-status]{display:block;min-block-size:1lh}
.demo-consent,#panel{border-radius:38.4px;corner-shape:superellipse(1.6)}
@media(max-width:959px){[data-stage]:is([data-returning],[data-answered]){height:110px}}

button,input{width:120px;height:44px;border:1px solid black;border-radius:17.6px;corner-shape:superellipse(1.5);background:white;color:black}
:focus-visible{outline:3px solid blue}
dialog{max-width:80%;border:1px solid}
a{display:inline-block;padding:6px}
pre{overflow:auto}
[hidden]{display:none}
@media(min-width:960px){[data-menu-button]{display:none}}
${fault.css ?? ""}
</style>
<body><a href="#main">Skip to content</a>
<header><a href="/">Home</a><button data-search-button>Search</button>
<button data-menu-button>Menu</button></header>
<main id="main"><div data-title-panel><h1>Guide</h1></div>
<div data-column><p>Text <code>code</code></p></div>
<div data-stage><div class="demo-consent">
<div id="choices" class="oc-bar"><button id="no" class="oc-btn">Reject all</button><button id="yes" class="oc-btn">Accept all</button></div>
<button id="settings">Settings</button>
<button data-oc-action="dismiss">Close</button>
<button hidden data-oc-open-preferences>Choose</button>
<span role="status" data-decision-status></span>
</div>
${demos.map((name) => '<div data-demo="' + name + '" data-state="asleep"></div>').join("")}
<canvas width="10" height="10"></canvas></div>
<section class="start-section"><pre tabindex="0"><code>Long line inside its own box: ${"a".repeat(150)}</code></pre></section>
${fault.html ?? ""}</main>
<dialog id="search" aria-label="Search"><input type="text" aria-label="Search"><a hidden href="/nuxt/">Nuxt</a><button id="more" hidden>Load more</button></dialog>
<dialog data-menu aria-label="Menu"><nav>${["Guides", "Recipes", "Reference", "GitHub", "Nuxt"].map((name) => '<a href="/">' + name + "</a>").join("")}</nav></dialog>
<dialog id="panel" class="oc-panel" aria-label="Settings"><p class="oc-meta" hidden>Privacy choices</p><fieldset><legend>Privacy choices</legend><p class="oc-purpose" style="border-radius:17.6px;corner-shape:superellipse(1.5)">Maps</p><p class="oc-purpose" style="border-radius:17.6px;corner-shape:superellipse(1.5)">Ads</p></fieldset><button class="oc-btn" data-oc-action="withdraw">Withdraw</button></dialog>
<script>
const prior=JSON.parse(localStorage.getItem('opencookie.start-page') || 'null');
if(prior?.schemaVersion===1 || (${Boolean(fault.invalidHint)} && prior))
 document.querySelector('[data-stage]').dataset.returning='';
</script>
<script type="module">
import '/_astro/index.astro_astro_type_script.fixture.js';
const $=s=>document.querySelector(s);
const search=$('#search');
$('[data-search-button]').onclick=()=>search.showModal();
search.querySelector('input').oninput=()=>search.querySelector('a').hidden=$('#more').hidden=false;
document.addEventListener('keydown',e=>{
 if(e.key==='/'||e.ctrlKey&&e.key==='k'){e.preventDefault();search.showModal()}
 const menu=$('[data-menu]');
 if(menu.open&&e.key==='Tab'&&document.activeElement===menu.lastChild.lastChild){e.preventDefault();menu.querySelector('a').focus()}
});
$('[data-menu-button]').onclick=()=>$('[data-menu]').showModal();
$('#settings').onclick=()=>$('#panel').showModal();
const stage=$('[data-stage]');
const key='opencookie.start-page';
const stored=JSON.parse(localStorage.getItem(key) || 'null');
function choose(value){
 if(value!=='close') localStorage.setItem(key,JSON.stringify({schemaVersion:1,record:{value}}));
 $('#choices').hidden=true;
 stage.dataset.answered='';
 $('[data-oc-action="dismiss"]').hidden=true;
 const opener=$('[data-oc-open-preferences]');
 opener.hidden=false;
 opener.textContent=value==='close'?'Choose':'Change choice';
 const status=$('[data-decision-status]');
 status.textContent=value==='yes'?'':value==='no'?'You said no. Nothing was loaded.':'No answer yet. Everything stays asleep.';
 opener.focus({preventScroll:true});
 const panels=[...document.querySelectorAll('[data-demo]')];
 for(const item of panels) item.dataset.state='asleep';
 if(value==='yes') Promise.all(panels.map(async item=>{
   const loaded=await fetch('/demo/'+item.dataset.demo+'.js').then(result=>result.ok,()=>false);
   if(loaded) item.dataset.state='running';
   return loaded;
 })).then(results=>{
   const failed=results.filter(result=>!result).length;
   status.textContent=failed?'You said yes. '+failed+' could not load.':'You said yes. All four are awake.';
   if(failed && ${Boolean(fault.lateJump)}) stage.style.height='135px';
 });
}
$('#yes').onclick=()=>choose('yes');
$('#no').onclick=()=>choose('no');
$('#panel button').onclick=()=>{$('#panel').close();choose('no')};
$('[data-oc-action="dismiss"]').onclick=()=>choose('close');
$('[data-oc-open-preferences]').onclick=()=>$('#panel').showModal();
if(stored?.schemaVersion===1) choose(stored.record.value);
if(${Boolean(fault.returnJump)} && stored?.schemaVersion===1) stage.style.height='125px';
delete stage.dataset.returning;
${fault.js ?? ""}
</script></body></html>`;
}

async function writePages(fault = {}, extra = fixture({})) {
  await writeFile(path.join(dist, "index.html"), fixture(fault));
  await writeFile(
    path.join(dist, "getting-started/nuxt/index.html"),
    fixture({}),
  );
  await writeFile(
    path.join(dist, "getting-started/plain-html/index.html"),
    extra,
  );
}

async function probe(width, fault, checkPage) {
  await writePages(fault);
  const context = await browser.newContext({
    viewport: { width, height: 900 },
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(2500);
    const issues = [];
    const network = await check.watch(page, "light", server.origin, issues);
    await page.goto(server.origin);
    await check.idle(page);
    const findings = await checkPage(page, network.files);
    network.report();
    return [...issues, ...findings];
  } finally {
    await context.close();
  }
}

test("all checks accept the good pages", async () => {
  await writePages();
  for (const [kind, width] of [
    ["start", 390],
    ["guide", 1440],
  ]) {
    const result = await visit(browser, server.origin, kind, "light", width);
    assert.deepEqual(result.issues, []);
    assert.ok(result.roundings > 0);
  }
  assert.deepEqual(
    (await auditBuiltRoutes(browser, server.origin, dist)).issues,
    [],
  );
});

const boxes = async (page) => (await check.inspectBoxes(page)).issues;

for (const [name, width, fault, detail, examine] of [
  [
    "backdrop rounding",
    390,
    { css: "#panel::backdrop{border-bottom-right-radius:4px}" },
    /::backdrop/,
    async (page) => {
      await page.locator("#settings").click();
      return boxes(page);
    },
  ],
  [
    "width",
    390,
    { html: '<div id="wide" style="width:2000px">Wide</div>' },
    /#wide/,
    boxes,
  ],
  ["axe", 390, { html: "<button></button>" }, /button-name/, check.axe],
  [
    "hosts",
    390,
    { js: "fetch('https://outside.invalid/').catch(()=>{})" },
    /outside.invalid/,
    () => [],
  ],
  [
    "demo",
    390,
    { js: "fetch('/demo/video.js')" },
    /before/,
    (page, files) => check.demo(page, files, false, "before"),
  ],
  [
    "button weight",
    390,
    { css: "#yes{font-weight:bold}" },
    /font-weight/,
    check.buttons,
  ],
  [
    "button typeface",
    390,
    { css: '#yes{font-family:"Geist Mono"}' },
    /font-family/,
    check.buttons,
  ],
  [
    "keyboard",
    390,
    { css: ":focus-visible{outline:none}" },
    /outline/,
    (page) => check.tabOrder(page),
  ],
  [
    "delayed film repaint",
    390,
    {},
    /moving film/,
    async (page) => {
      await page.locator("canvas").evaluate((canvas) => {
        setTimeout(() => {
          canvas.getContext("2d").fillRect(0, 0, 5, 5);
        }, 180);
      });
      return check.motion(page, true);
    },
  ],
  [
    "motion",
    390,
    { css: "p{transition:color .02s}" },
    /transition/,
    (page) => check.motion(page, false),
  ],
  ["type", 1440, { css: "h1{font-family:serif}" }, /serif/, check.type],
  [
    "column",
    1440,
    { css: "[data-column]{width:min(790px,100%)}" },
    /790/,
    check.column,
  ],
  [
    "old",
    390,
    {
      css: "main{background:repeating-linear-gradient(white,white 10px,#eee 11px)}",
    },
    /gradient/,
    boxes,
  ],
  [
    "stretched corner",
    390,
    {
      html: '<p id="barrel" style="border-radius:33px/50%;corner-shape:superellipse(1.3)">Wide</p>',
    },
    /stretched corner 33px 50%, #barrel/,
    boxes,
  ],
  [
    "button corner",
    390,
    { css: "#settings{border-radius:8px}" },
    /button corner 8px superellipse\(1\.5\) should be 17\.6px superellipse\(1\.5\), #settings/,
    boxes,
  ],
  [
    "button corner shape",
    390,
    { css: "#settings{corner-shape:superellipse(1.3)}" },
    /button corner 17\.6px superellipse\(1\.3\) should be 17\.6px superellipse\(1\.5\), #settings/,
    boxes,
  ],
  [
    "one odd button corner",
    390,
    { css: "#settings{border-top-right-radius:8px}" },
    /button corner 17\.6px 8px 17\.6px 17\.6px superellipse\(1\.5\) should be 17\.6px superellipse\(1\.5\), #settings/,
    boxes,
  ],
  [
    "percentage button corner",
    390,
    { css: "#settings{border-top-right-radius:17.6%}" },
    /stretched corner 17\.6%, #settings/,
    boxes,
  ],
  [
    "button among the search results",
    390,
    { css: "#more{border-radius:3px}" },
    /button corner 3px .*, #more/,
    async (page) => {
      const found = [];
      await check.search(page, null, async () => {
        found.push(...(await boxes(page)));
      });
      return found;
    },
  ],
  [
    "decision line",
    390,
    { js: "$('[data-decision-status]').removeAttribute('role')" },
    /decision-status/,
    async (page) => {
      await check.choice(page, false).click();
      return check.decisionCopy(page, "You said no. Nothing was loaded.");
    },
  ],
  [
    "settings corner",
    390,
    { css: "#panel{border-radius:26.4px}" },
    /settings dialog radius 26.4px should match the card radius 38.4px/,
    async (page) => {
      await page.locator("#settings").click();
      return check.settingsCorner(page);
    },
  ],
  [
    "settings corner shape",
    390,
    { css: "#panel{corner-shape:superellipse(1.3)}" },
    /settings dialog shape superellipse\(1\.3\) should match the card shape superellipse\(1\.6\)/,
    async (page) => {
      await page.locator("#settings").click();
      return check.settingsCorner(page);
    },
  ],
  [
    "settings buttons",
    390,
    { css: "#panel .oc-btn{border-radius:10.4px}" },
    /settings buttons 10.4px .* should have the same corner as the answers 17.6px/,
    async (page) => {
      await page.locator("#settings").click();
      return check.settingsCorner(page);
    },
  ],
  [
    "settings rows after the first",
    390,
    { css: "#panel .oc-purpose:last-of-type{border-radius:10.4px!important}" },
    /settings rows 10.4px .* should have the same corner as the buttons 17.6px/,
    async (page) => {
      await page.locator("#settings").click();
      return check.settingsCorner(page);
    },
  ],
  [
    "settings rows",
    390,
    { css: "#panel .oc-purpose{border-radius:10.4px!important}" },
    /settings rows 10.4px .* should have the same corner as the buttons 17.6px/,
    async (page) => {
      await page.locator("#settings").click();
      return check.settingsCorner(page);
    },
  ],
  [
    "settings repeats Privacy choices",
    390,
    { js: "$('.oc-meta').hidden=false" },
    /Privacy choices/,
    async (page) => {
      await page.locator("#settings").click();
      return check.settingsCopy(page);
    },
  ],
]) {
  test(name + " identifies its planted fault", async () => {
    const issues = await probe(width, fault, examine);
    assert.match(issues.join("\n"), detail);
  });
}

for (const [name, attribute] of [
  ["title panel", "data-title-panel"],
  ["column", "data-column"],
]) {
  test(name + " is required on an unsampled route", async () => {
    await writePages(
      {},
      fixture({}).replace("<div " + attribute + ">", "<div>"),
    );
    const { issues } = await auditBuiltRoutes(browser, server.origin, dist);
    assert.deepEqual(issues, [
      `/getting-started/plain-html/index.html: missing [${attribute}]`,
    ]);
  });
}

test("roundings are checked on an unsampled route", async () => {
  await writePages(
    {},
    fixture({
      html: '<p id="square" style="border-radius:4px;corner-shape:round">Round</p>',
    }),
  );
  const { issues } = await auditBuiltRoutes(browser, server.origin, dist);
  assert.match(issues.join("\n"), /plain-html.*#square/u);
});

for (const [name, fault, detail] of [
  [
    "dark-only rounding",
    {
      html: '<p id="dark-rounding">Round</p>',
      css: '@media(prefers-color-scheme:dark){[data-theme="dark"] #dark-rounding{border-radius:4px;corner-shape:round}}',
    },
    /plain-html.*dark-rounding/u,
  ],
  [
    "320 px overflow",
    {
      html: '<div id="narrow-overflow">Wide</div>',
      css: "@media(max-width:320px){#narrow-overflow{width:350px}}",
    },
    /plain-html.*narrow-overflow/u,
  ],
]) {
  test(name + " is checked on an unsampled route", async () => {
    await writePages({}, fixture(fault));
    const { issues } = await auditBuiltRoutes(browser, server.origin, dist);
    assert.match(issues.join("\n"), detail);
  });
}

for (const [name, width, fault, detail, examine] of [
  [
    "phone stage",
    390,
    { css: "[data-stage]{height:160px!important}" },
    /did not shrink/,
    async (page) => {
      const before = await check.stage(page);
      await check.choice(page, false).click();
      return check.jump(page, before, true);
    },
  ],
  [
    "returning stage",
    320,
    { returnJump: true },
    /returning visitor stage shifted/,
    async (page) => {
      await check.choice(page, false).click();
      const answered = await check.stage(page);
      const early = await check.captureStageBeforeRuntime(page, () =>
        page.reload(),
      );
      await check.idle(page);
      return check.returningStage(page, answered, early);
    },
  ],
  [
    "invalid stored answer",
    390,
    { invalidHint: true },
    /invalid stored choice shifted/,
    async (page) => {
      const initial = await check.stage(page);
      await page.evaluate(() =>
        localStorage.setItem(
          "opencookie.start-page",
          '{"schemaVersion":999,"record":{}}',
        ),
      );
      const early = await check.captureStageBeforeRuntime(page, () =>
        page.reload(),
      );
      await check.idle(page);
      return check.invalidStoredChoice(page, initial, early);
    },
  ],
]) {
  test(name + " identifies its planted fault", async () => {
    const issues = await probe(width, fault, examine);
    assert.match(issues.join("\n"), detail);
  });
}

test("the desktop breakpoint detects a height change after a choice", async () => {
  await writePages({
    css: "@media(width:960px){[data-answered]{height:180px}}",
  });
  const { issues } = await visit(browser, server.origin, "start", "light", 960);
  assert.match(issues.join("\n"), /jump height/u);
});

test("the desktop breakpoint detects a height change in just the middle card", async () => {
  await writePages({
    css: "@media(width:960px){[data-answered] .demo-consent{height:135px}}",
  });
  const { issues } = await visit(browser, server.origin, "start", "light", 960);
  assert.match(issues.join("\n"), /jump height.*\.demo-consent/u);
  assert.doesNotMatch(issues.join("\n"), /jump height.*\[data-stage\]/u);
});

test("the search results are checked at every width", async () => {
  await writePages({
    css: "@media(width:320px){#more{border-radius:3px}}",
  });
  const { issues } = await visit(browser, server.origin, "start", "light", 320);
  assert.match(issues.join("\n"), /button corner 3px .*, #more/);
});

test("late failures must leave the returning stage in place", async () => {
  await writePages({ lateJump: true });
  const { issues } = await visit(browser, server.origin, "start", "light", 320);
  assert.match(issues.join("\n"), /jump height.*\[late demo failures\]/u);
});

test("partial check uses the 404, saves shots and rejects missing routes and zero roundings", async () => {
  await writePages();
  const shots = path.join(dist, "shots");
  const logs = [];
  assert.equal(
    await runLook({
      dist,
      only: "missing",
      shots,
      browser,
      log: (line) => logs.push(line),
    }),
    true,
  );
  assert.match(
    logs.join("\n"),
    /partial.*1 page.*2 modes.*7 widths.*[1-9]\d* roundings/i,
  );
  for (const width of [390, 768, 1440])
    for (const mode of ["light", "dark"])
      assert.ok(
        (await readFile(path.join(shots, `missing-${mode}-${width}.png`)))
          .length,
      );
  const errors = [];
  assert.equal(
    await runLook({
      dist,
      only: "api",
      browser,
      log: () => {},
      error: (line) => errors.push(line),
    }),
    false,
  );
  assert.match(errors.join("\n"), /LOOK ERROR: api light 390: .*404/u);
  assert.match(errors.join("\n"), /zero roundings/i);
});
