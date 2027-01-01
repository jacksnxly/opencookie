import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { measureDropIn } from "./record-released-cdn.mjs";
import {
  sha384Integrity,
  validateCdnIntegrityMetadata,
} from "./verify-cdn-sri-lib.mjs";

export function inspectHtml(html, inspect) {
  const view = new Window({
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
    },
  });
  try {
    view.document.write(html);
    return inspect(view.document);
  } finally {
    void view.happyDOM.close();
  }
}

export function verifyInstallCommands(html, version, count) {
  assert.match(
    version ?? "",
    /^\d+\.\d+\.\d+$/u,
    "Invalid release CLI version",
  );
  const actual = inspectHtml(html, (doc) =>
    [...doc.querySelectorAll("[data-install-command]")].map(
      (node) => node.textContent,
    ),
  );
  assert.deepEqual(
    actual,
    Array(count).fill(`npx opencookie@${version} init`),
    "Built install commands differ from the release CLI version",
  );
}

export function verifyRobots(text, origin) {
  assert.equal(
    text.replaceAll("\r\n", "\n"),
    `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`,
    "Wrong robots.txt lines",
  );
}

function pagesPattern(pattern) {
  // Fail verification for any Pages header pattern this parser cannot model.
  assert.match(
    pattern,
    /^(?:https:\/\/[^/:]+)?\//u,
    "Invalid Pages header path",
  );
  assert.doesNotMatch(pattern, /\*.*\*/u, "Pages allows one splat per pattern");
  const absolute = pattern.startsWith("https://");
  const names = new Set();
  const hostLength = absolute ? pattern.indexOf("/", 8) : 0;
  const regex = (absolute ? pattern.slice(8) : pattern).replace(
    /\*|:([A-Za-z]\w*)|[.+?^$${}()|[\]\\]/gu,
    (match, name, offset) => {
      if (match === "*") return "(?<splat>.*)";
      if (name) {
        assert.ok(!names.has(name), "Repeated Pages header placeholder");
        names.add(name);
        return `(?<${name}>${absolute && offset < hostLength - 8 ? "[^./]+" : "[^/]+"})`;
      }
      return `\\${match}`;
    },
  );
  const compiled = new RegExp(`^${regex}$`, "u");
  return (url) =>
    compiled.exec(absolute ? url.hostname + url.pathname : url.pathname);
}

// Cloudflare Pages combines matching blocks in order and allows explicit detach.
export function parsePagesHeaders(source) {
  const rules = [];
  let rule;
  for (const line of source.split(/\r?\n/u)) {
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    if (!/^\s/u.test(line)) {
      rule = { matches: pagesPattern(text), headers: [] };
      rules.push(rule);
      continue;
    }
    const header = /^(?:! ([\w-]+)|([\w-]+):\s*(.*))$/u.exec(text);
    assert.ok(rule && header, `Invalid Pages header: ${text}`);
    const [, detach, name, value] = header;
    rule.headers.push([(detach ?? name).toLowerCase(), value]);
  }
  return (address) => {
    const url = new URL(address);
    const headers = new Map();
    for (const { matches, headers: changes } of rules) {
      const match = matches(url);
      if (!match) continue;
      for (const [name, value] of changes) {
        if (value === undefined) {
          headers.delete(name);
          continue;
        }
        const expanded = value.replace(
          /:([A-Za-z]\w*)/gu,
          (token, key) => match.groups?.[key] ?? token,
        );
        headers.set(
          name,
          headers.has(name) ? `${headers.get(name)}, ${expanded}` : expanded,
        );
      }
    }
    return Object.fromEntries(headers);
  };
}

export function verifyPageHeaders(headersFor, url, baseHeaders = {}) {
  const headers = headersFor(url);
  const csp = headers["content-security-policy"];
  assert.ok(
    csp?.includes("default-src 'none'") && !/unsafe-|https?:|\*/u.test(csp),
    `Missing strict site CSP for ${url}`,
  );
  for (const [name, value] of Object.entries(baseHeaders))
    assert.equal(headers[name], value, `Wrong ${name} on ${url}`);
}

export function verifyDropInRecord(pin, bytes) {
  validateCdnIntegrityMetadata(pin);
  assert.ok(
    Number.isSafeInteger(pin.gzipBytes) && pin.gzipBytes > 0,
    "Invalid recorded gzip size",
  );
  assert.ok(
    Array.isArray(pin.tokens) &&
      pin.tokens.length > 0 &&
      pin.tokens.every(
        (token, index) =>
          /^--oc-[a-z]+(?:-[a-z]+)*$/u.test(token) &&
          (index === 0 || pin.tokens[index - 1] < token),
      ),
    "Invalid recorded theme tokens",
  );
  if (!bytes) return;
  assert.equal(
    sha384Integrity(bytes),
    pin.integrity,
    "Cached drop-in checksum differs from the release pin",
  );
  const actual = measureDropIn(bytes);
  assert.equal(
    pin.gzipBytes,
    actual.gzipBytes,
    "Recorded gzip size differs from pinned bytes",
  );
  assert.deepEqual(
    pin.tokens,
    actual.tokens,
    "Recorded theme tokens differ from pinned bytes",
  );
}
