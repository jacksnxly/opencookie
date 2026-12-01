import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { afterEach, describe, it } from "node:test";

import ts from "typescript";

import { createPlainFixtureServer } from "../../fixtures/plain-cdn/server.mjs";

const fixtureRoot = new URL("../../fixtures/plain-cdn/", import.meta.url);
const cdnPin = JSON.parse(
  await readFile(
    new URL(
      "../../packages/adapters/vanilla/cdn-integrity.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const servers = new Set();

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.add(server);
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

function requestFixture(port, pathname, hostname, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get(
      {
        headers: { ...headers, host: `${hostname}:4400` },
        host: "127.0.0.1",
        path: pathname,
        port,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            body: Buffer.concat(chunks),
            headers: response.headers,
            statusCode: response.statusCode,
          });
        });
      },
    );
    request.on("error", reject);
  });
}

afterEach(async () => {
  await Promise.all(
    [...servers].map(async (server) => {
      server.close();
      await once(server, "close");
    }),
  );
  servers.clear();
});

describe("plain CDN fixture", () => {
  it("records reproducible scaffold provenance and the exact public snippet", async () => {
    const provenance = JSON.parse(
      await readFile(new URL(".scaffold.json", fixtureRoot), "utf8"),
    );
    const integrity = JSON.parse(
      await readFile(
        new URL(
          "../../packages/adapters/vanilla/cdn-integrity.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ).integrity;
    const source = await readFile(new URL("index.html", fixtureRoot), "utf8");

    assert.equal(provenance.fixture, "plain-cdn");
    assert.equal(provenance.scaffoldedAt, "2026-08-22");
    assert.match(provenance.standard, /HTML Living Standard/u);
    assert.match(
      source,
      new RegExp(
        `https://cdn[.]jsdelivr[.]net/npm/@opencookie-dev/vanilla@${cdnPin.version.replaceAll(".", "[.]")}/dist/auto[.]iife[.]js`,
        "u",
      ),
    );
    assert.equal(typeof integrity, "string");
    assert.ok(source.includes(`integrity="${integrity}"`));
    assert.match(source, /crossorigin="anonymous"/u);
    for (const attribute of [
      "data-oc-policy-version",
      "data-oc-storage-key",
      "data-oc-storage",
      "data-oc-cookie-domain",
      "data-oc-registrable-domain",
      "data-oc-purpose-id",
      "data-oc-purpose-label",
      "data-oc-purpose-description",
      "data-oc-google-consent-mode",
      "data-oc-google-analytics-resource",
      "data-oc-gpc-purpose-id",
      "data-oc-server-gpc",
    ]) {
      assert.match(source, new RegExp(`${attribute}=`, "u"));
    }
    assert.match(source, /type="text\/plain"/u);
    assert.match(source, /data-oc-resource="analytics-script"/u);
  });

  it("projects only the exact Sec-GPC request signal into server-rendered markup", async () => {
    const server = createPlainFixtureServer();
    const port = await listen(server);
    const enabled = await requestFixture(
      port,
      "/",
      "app.plain-cdn.opencookie.test",
      { "sec-gpc": "1" },
    );
    const absent = await requestFixture(
      port,
      "/",
      "app.plain-cdn.opencookie.test",
    );
    const invalid = await requestFixture(
      port,
      "/",
      "app.plain-cdn.opencookie.test",
      { "sec-gpc": "0" },
    );

    assert.match(
      enabled.body.toString("utf8"),
      /data-oc-server-gpc="enabled"/u,
    );
    assert.match(absent.body.toString("utf8"), /data-oc-server-gpc="absent"/u);
    assert.match(invalid.body.toString("utf8"), /data-oc-server-gpc="absent"/u);
  });

  it("serves the exact local IIFE mirror and real role-specific responses", async () => {
    const server = createPlainFixtureServer();
    const port = await listen(server);
    const page = await requestFixture(
      port,
      "/",
      "app.plain-cdn.opencookie.test",
    );
    const html = page.body.toString("utf8");

    assert.equal(page.statusCode, 200);
    assert.equal(page.headers["x-opencookie-cdn-substitution"], "local");
    assert.match(html, /src="\/__opencookie\/auto[.]iife[.]js"/u);
    assert.doesNotMatch(html, /cdn[.]jsdelivr[.]net/u);

    const bundle = await requestFixture(
      port,
      "/__opencookie/auto.iife.js",
      "app.plain-cdn.opencookie.test",
    );
    assert.equal(bundle.statusCode, 200);
    assert.match(bundle.headers["content-type"] ?? "", /javascript/u);
    assert.ok(bundle.body.byteLength > 10_000);

    const shortExpiry = await requestFixture(
      port,
      "/short-expiry",
      "app.plain-cdn.opencookie.test",
    );
    const shortExpiryHtml = shortExpiry.body.toString("utf8");
    assert.match(shortExpiryHtml, /data-oc-expiry-ms="1000"/u);
    assert.match(shortExpiryHtml, /data-oc-consent-duration-ms="1000"/u);

    const tracker = await requestFixture(
      port,
      "/analytics.js",
      "tracker.plain-cdn.opencookie.test",
    );
    assert.equal(tracker.statusCode, 200);
    assert.equal(tracker.headers["x-opencookie-resource"], "analytics");
  });

  it("serves the purposeStores page on the built ESM under a strict nonce CSP", async () => {
    const server = createPlainFixtureServer();
    const port = await listen(server);
    const host = "app.plain-cdn.opencookie.test";
    const response = await requestFixture(port, "/__purpose-stores", host);
    const policy = response.headers["content-security-policy"] ?? "";
    const html = response.body.toString("utf8");

    assert.equal(response.statusCode, 200);
    assert.match(response.headers["content-type"] ?? "", /^text\/html/u);
    assert.equal(
      policy,
      [
        "default-src 'self'",
        "script-src 'self' 'nonce-fixture-nonce'",
        "style-src 'self' 'nonce-fixture-nonce'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
    );
    // It starts OpenCookie from a module, never from the drop-in.
    assert.doesNotMatch(html, /auto[.]iife[.]js|cdn[.]jsdelivr[.]net/u);
    assert.match(
      html,
      /<script\s+type="module"\s+nonce="fixture-nonce"\s+src="\/purpose-stores[.]js"/u,
    );

    const importMap =
      /<script type="importmap" nonce="fixture-nonce">([^<]+)<\/script>/u.exec(
        html,
      );
    assert.ok(importMap);
    const { imports } = JSON.parse(importMap[1]);
    const builtEntries = {
      "@opencookie-dev/core": "../../packages/core/dist/index.js",
      "@opencookie-dev/core/domain": "../../packages/core/dist/domain.js",
      "@opencookie-dev/core/infrastructure":
        "../../packages/core/dist/infrastructure.js",
      "@opencookie-dev/vanilla":
        "../../packages/adapters/vanilla/dist/index.js",
    };
    assert.deepEqual(
      Object.keys(imports).sort(),
      Object.keys(builtEntries).sort(),
    );
    for (const [specifier, file] of Object.entries(builtEntries)) {
      const module = await requestFixture(port, imports[specifier], host);
      assert.equal(module.statusCode, 200, specifier);
      assert.match(module.headers["content-type"] ?? "", /javascript/u);
      assert.ok(
        module.body.equals(await readFile(new URL(file, import.meta.url))),
        specifier,
      );
      // Each module it imports is one the map serves.
      const { importedFiles } = ts.preProcessFile(
        module.body.toString("utf8"),
        true,
        true,
      );
      for (const { fileName } of importedFiles) {
        assert.ok(Object.hasOwn(imports, fileName), `${specifier} ${fileName}`);
      }
    }

    const script = await requestFixture(port, "/purpose-stores.js", host);
    assert.equal(script.statusCode, 200);
    assert.match(script.headers["content-type"] ?? "", /javascript/u);
    assert.match(
      script.body.toString("utf8"),
      /analytics: \["cookie:oc_vendor_[*]", "local:oc_vendor_[*]"\]/u,
    );
  });

  it("serves a strict nonce CSP route without unsafe tokens", async () => {
    const server = createPlainFixtureServer();
    const port = await listen(server);
    const response = await requestFixture(
      port,
      "/strict-csp",
      "app.plain-cdn.opencookie.test",
    );
    const policy = response.headers["content-security-policy"] ?? "";
    const html = response.body.toString("utf8");

    assert.match(policy, /script-src 'self' 'nonce-fixture-nonce'/u);
    assert.match(policy, /style-src 'self' 'nonce-fixture-nonce'/u);
    assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/u);
    assert.match(html, /nonce="fixture-nonce"/u);
  });
});
