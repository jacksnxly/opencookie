import assert from "node:assert/strict";
import { execFile } from "node:child_process";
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
import { promisify } from "node:util";

import { chromium } from "@playwright/test";
import { serve, visit } from "./verify-docs-look.mjs";

const command = path.join(import.meta.dirname, "verify-docs-look.mjs");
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
  await mkdir(path.join(dist, "getting-started/nuxt"), { recursive: true });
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
button,input{width:120px;height:44px;border:1px solid black;border-radius:6px;corner-shape:superellipse(1.6);background:white;color:black}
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
<div data-stage>
<div id="choices"><button id="no">Reject all</button><button id="yes">Accept all</button></div>
<button id="settings">Settings</button>
${demos.map((name) => '<div data-demo="' + name + '" data-state="asleep"></div>').join("")}
<canvas width="10" height="10"></canvas></div>
<pre tabindex="0"><code>Long line inside its own box: ${"a".repeat(150)}</code></pre>
${fault.html ?? ""}</main>
<dialog id="search" aria-label="Search"><input type="text" aria-label="Search"><a hidden href="/nuxt/">Nuxt</a></dialog>
<dialog data-menu aria-label="Menu"><nav>${["Guides", "Recipes", "Reference", "GitHub", "Nuxt"].map((name) => '<a href="/">' + name + "</a>").join("")}</nav></dialog>
<dialog id="panel" aria-label="Settings"><button data-oc-action="withdraw">Withdraw</button></dialog>
<script>
const $=s=>document.querySelector(s);
const search=$('#search');
$('[data-search-button]').onclick=()=>search.showModal();
search.querySelector('input').oninput=()=>search.querySelector('a').hidden=false;
document.addEventListener('keydown',e=>{
 if(e.key==='/'||e.ctrlKey&&e.key==='k'){e.preventDefault();search.showModal()}
 const menu=$('[data-menu]');
 if(menu.open&&e.key==='Tab'&&document.activeElement===menu.lastChild.lastChild){e.preventDefault();menu.querySelector('a').focus()}
});
$('[data-menu-button]').onclick=()=>$('[data-menu]').showModal();
$('#settings').onclick=()=>$('#panel').showModal();
function choose(value){
 localStorage.choice=value;
 $('#choices').hidden=true;
 $('#settings').focus({preventScroll:true});
 for(const item of document.querySelectorAll('[data-demo]')){
 item.dataset.state=value==='yes'?'running':'asleep';
 if(value==='yes') fetch('/demo/'+item.dataset.demo+'.js');
 }
}
$('#yes').onclick=()=>choose('yes');
$('#no').onclick=()=>choose('no');
$('#panel button').onclick=()=>{$('#panel').close();choose('no')};
if(localStorage.choice)choose(localStorage.choice);
${fault.js ?? ""}
</script></body></html>`;
}

async function judge(fault) {
  const html = fixture(fault);
  await writeFile(path.join(dist, "index.html"), html);
  await writeFile(path.join(dist, "getting-started/nuxt/index.html"), html);
  const issues = [];
  for (const [kind, width] of [
    ["start", 390],
    ["guide", 1440],
  ]) {
    const result = await visit(browser, server.origin, kind, "light", width);
    issues.push(...result.issues);
    assert.ok(result.roundings > 0);
  }
  return issues;
}

test("all checks accept the good pages", async () =>
  assert.deepEqual(await judge({}), []));

for (const [check, fault, detail] of [
  [
    "rounding",
    { css: "#panel::backdrop{border-bottom-right-radius:4px}" },
    /::backdrop/,
  ],
  [
    "width",
    { html: '<div id="wide" style="width:2000px">Wide</div>' },
    /#wide/,
  ],
  ["axe", { html: "<button></button>" }, /button-name/],
  [
    "hosts",
    { js: "fetch('https://outside.invalid/').catch(()=>{})" },
    /outside.invalid/,
  ],
  ["demo", { js: "fetch('/demo/video.js')" }, /before/],
  ["buttons", { css: "#yes{font-weight:bold}" }, /font-weight/],
  [
    "jump",
    {
      js: "$('#yes').addEventListener('click',()=> $('[data-stage]').style.height='180px')",
    },
    /height/,
  ],
  ["keyboard", { css: ":focus-visible{outline:none}" }, /outline/],
  ["motion", { css: "p{transition:color .02s}" }, /transition/],
  ["type", { css: "h1{font-family:serif}" }, /serif/],
  ["column", { css: "[data-column]{width:min(790px,100%)}" }, /790/],
  [
    "old",
    {
      css: "main{background:repeating-linear-gradient(white,white 10px,#eee 11px)}",
    },
    /gradient/,
  ],
]) {
  test(check + " catches its fault alone", async () => {
    const issues = await judge(fault);
    assert.deepEqual(
      [...new Set(issues.map((issue) => issue.split(" ")[0]))],
      [check],
      issues.join("\n"),
    );
    assert.match(issues.join("\n"), detail);
  });
}

test("partial command checks the 404, saves shots and fails on missing routes and zero roundings", async () => {
  const run = promisify(execFile);
  const shots = path.join(dist, "shots");
  const { stdout } = await run(process.execPath, [
    command,
    "--dist",
    dist,
    "--only=missing",
    "--shots",
    shots,
  ]);
  assert.match(
    stdout,
    /partial.*1 page.*2 modes.*7 widths.*[1-9]\d* roundings/i,
  );
  for (const width of [390, 768, 1440])
    for (const mode of ["light", "dark"])
      assert.ok(
        (await readFile(path.join(shots, `missing-${mode}-${width}.png`)))
          .length,
      );
  await assert.rejects(
    run(process.execPath, [command, "--dist", dist, "--only=api"]),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /LOOK ERROR: api light 390: .*404/);
      assert.match(error.stderr, /zero roundings/i);
      return true;
    },
  );
});
