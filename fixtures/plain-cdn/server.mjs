import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { pathToFileURL } from "node:url";

// The pinned CDN address follows the recorded package version, so a version
// bump cannot leave the fixture serving a page whose script never loads.
const cdnPin = JSON.parse(
  await readFile(
    new URL(
      "../../packages/adapters/vanilla/cdn-integrity.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const PUBLIC_CDN_URL = `https://cdn.jsdelivr.net/npm/${cdnPin.package}@${cdnPin.version}/${cdnPin.file}`;
const LOCAL_CDN_URL = "/__opencookie/auto.iife.js";
const fixtureRoot = new URL("./", import.meta.url);
const bundleUrl = new URL(
  "../../packages/adapters/vanilla/dist/auto.iife.js",
  import.meta.url,
);
const allowedHosts = new Set([
  "app.plain-cdn.opencookie.test",
  "shop.plain-cdn.opencookie.test",
  "tracker.plain-cdn.opencookie.test",
]);
// The built ESM a site imports to start OpenCookie from its own code. The
// drop-in takes no purposeStores, so the page at PURPOSE_STORES_ROUTE imports
// this ESM instead, mapping each bare specifier to one of these paths.
const localModules = new Map(
  Object.entries({
    "/__opencookie/esm/core/domain.js": "../../packages/core/dist/domain.js",
    "/__opencookie/esm/core/index.js": "../../packages/core/dist/index.js",
    "/__opencookie/esm/core/infrastructure.js":
      "../../packages/core/dist/infrastructure.js",
    "/__opencookie/esm/vanilla/index.js":
      "../../packages/adapters/vanilla/dist/index.js",
  }).map(([pathname, file]) => [pathname, new URL(file, import.meta.url)]),
);
const PURPOSE_STORES_ROUTE = "/__purpose-stores";
// A page that keeps the decision in a `__Host-` cookie, the routes that read
// it as a server would, and the route that tries to plant a decision under it.
const HOST_PREFIX_ROUTE = "/__host-prefix";
const HOST_PREFIX_KEY = "__Host-opencookie-consent";
const PLANT_HOST = "plain-cdn.opencookie.test";
const PLANT_LABEL = /^[a-z0-9-]+$/u;
// RFC 6265 cookie-octet: no controls, SP, DQUOTE, comma, semicolon, backslash.
const COOKIE_VALUE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/u;
// A page whose declared scripts wait for its load or the first interaction,
// and the image it shows, which the server holds back so the load comes late.
const DELAYED_START_ROUTE = "/__delayed-start";
const DELAYED_IMAGE_ROUTE = "/__delayed-image";
// A page with one blocked analytics script and a button that reopens the
// choices, for a test that makes the storage of a new choice fail.
const FAILED_CORRECTION_ROUTE = "/__failed-correction";
// A page whose drop-in asks Google to redact ads data, with one blocked
// advertising script mapped to ad_storage.
const ADS_DATA_REDACTION_ROUTE = "/__ads-data-redaction";
// A page without gtag whose drop-in has a Google mode, and a stand-in for
// Google's gtag.js that loads after it.
const GTAG_STUB_ROUTE = "/__gtag-stub";
const DELAYED_IMAGE_MS = 1_500;
// A transparent 1x1 GIF.
const PIXEL = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);
// As strict as /strict-csp: nonce or same-origin scripts and styles only.
const PURPOSE_STORES_CSP = [
  "default-src 'self'",
  "script-src 'self' 'nonce-fixture-nonce'",
  "style-src 'self' 'nonce-fixture-nonce'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

// The plant page writes the same four forms again from script, then a control
// cookie, then marks itself done. It reads label and value from its own query,
// which the route has already checked.
const PLANT_PAGE = `<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>Plant</title></head>
  <body>
    <p>Planting.</p>
    <script>
      const query = new URLSearchParams(location.search);
      const label = query.get("label");
      const value = query.get("value");
      const key = "${HOST_PREFIX_KEY}";
      const domain = "Domain=${PLANT_HOST}; Path=/; Secure; SameSite=Lax";
      document.cookie = key + "=" + value + "; " + domain;
      document.cookie = "=" + key + "=" + value + "; " + domain;
      document.cookie = key + "=" + value + "; Path=/; Secure; SameSite=Lax";
      document.cookie = key + "=" + value + "; Path=/; SameSite=Lax";
      document.cookie =
        "oc_plant_script_" + label + "=1; Domain=${PLANT_HOST}; Path=/; SameSite=Lax";
      document.documentElement.dataset.planted = "done";
    </script>
  </body>
</html>
`;

// One installed policy with a single purpose, and a reader for the key the
// host-prefix page stores its decision under, both from core's built output.
async function hostPrefixReader() {
  const [
    { createPolicySnapshot, definePolicy },
    { createConsentCookieReader },
  ] = await Promise.all([
    import(new URL("../../packages/core/dist/index.js", import.meta.url).href),
    import(new URL("../../packages/core/dist/server.js", import.meta.url).href),
  ]);
  const policy = {
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Analytics disclosure.",
        id: "analytics",
        label: "Analytics",
        operationIds: ["aggregate-measurement"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["session"],
      },
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  };
  const defined = definePolicy(policy);
  if (!defined.ok) throw new Error("The host-prefix policy must be valid.");
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: defined.policy,
    policyVersion: "policy-1",
  });
  const installedPolicy = {
    catalogueDigest: snapshot.catalogueDigest,
    catalogueRevision: "catalogue-1",
    decisionSurfaceDigest: snapshot.decisionSurfaceDigest,
    policy,
    policyVersion: "policy-1",
  };
  return {
    installedPolicy,
    reader: createConsentCookieReader({
      installedPolicy,
      key: HOST_PREFIX_KEY,
    }),
  };
}

// The name of each cookie in a Cookie header: the text before its first `=`.
function cookieNames(header) {
  if (header === undefined || header === "") return [];
  return header
    .split(";")
    .map((pair) => pair.slice(0, Math.max(pair.indexOf("="), 0)))
    .map((name) => name.replace(/^[ \t]+|[ \t]+$/gu, ""));
}

function contentType(pathname) {
  if (pathname.endsWith(".css")) return "text/css; charset=utf-8";
  if (pathname.endsWith(".js")) return "text/javascript; charset=utf-8";
  return "text/html; charset=utf-8";
}

function send(response, statusCode, body, headers = {}) {
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-type": "text/plain; charset=utf-8",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  response.end(body);
}

async function fixtureAsset(pathname) {
  const filename = pathname.slice(1);
  if (
    ![
      "essential.js",
      "fixture.js",
      "host-prefix.js",
      "mock-gtag.js",
      "purpose-stores.js",
      "site.css",
    ].includes(filename)
  ) {
    return undefined;
  }
  return readFile(new URL(filename, fixtureRoot));
}

function renderStorageFixtureRoute(html, pathname, localIntegrity) {
  const mode =
    pathname === "/__storage/local"
      ? "local"
      : pathname === "/__storage/cookie"
        ? "cookie"
        : undefined;
  if (mode === undefined) return html;
  const marked = html
    .replace("<html ", `<html data-oc-storage-fixture="${mode}" `)
    .replace(/\bintegrity="[^"]+"/u, `integrity="${localIntegrity}"`);
  if (mode === "cookie") return marked;
  return marked
    .replace('data-oc-storage="cookie"', 'data-oc-storage="local-storage"')
    .replace(/\s+data-oc-cookie-domain="[^"]*"/u, "")
    .replace(/\s+data-oc-registrable-domain="[^"]*"/u, "");
}

export function createPlainFixtureServer() {
  let localBundlePromise;
  const localBundle = () => {
    localBundlePromise ??= readFile(bundleUrl);
    return localBundlePromise;
  };
  // Loaded on first use; a failed load is forgotten so a later request retries.
  let hostPrefixPromise;
  const hostPrefix = () => {
    if (hostPrefixPromise === undefined) {
      const loading = hostPrefixReader();
      hostPrefixPromise = loading;
      loading.catch(() => {
        if (hostPrefixPromise === loading) hostPrefixPromise = undefined;
      });
    }
    return hostPrefixPromise;
  };
  const loadHostPrefix = async (response) => {
    try {
      return await hostPrefix();
    } catch {
      send(response, 500, "Host-prefix reader unavailable.");
      return undefined;
    }
  };
  return http.createServer(async (request, response) => {
    const hostname = (request.headers.host ?? "").split(":")[0]?.toLowerCase();
    if (hostname === undefined || !allowedHosts.has(hostname)) {
      send(response, 421, "Unknown fixture host.");
      return;
    }
    const requestedUrl = new URL(request.url ?? "/", `http://${hostname}`);

    try {
      if (requestedUrl.pathname === "/__fixture/health") {
        send(response, 200, "ready", {
          "x-opencookie-fixture-health": "ready",
        });
        return;
      }

      if (hostname.startsWith("tracker.")) {
        if (requestedUrl.pathname === "/analytics.js") {
          send(
            response,
            200,
            "globalThis.__ocAnalyticsLoads = (globalThis.__ocAnalyticsLoads ?? 0) + 1; document.cookie = 'oc_optional_loaded=1; Path=/; SameSite=Lax';",
            {
              "content-type": "text/javascript; charset=utf-8",
              "x-opencookie-resource": "analytics",
            },
          );
          return;
        }
        if (requestedUrl.pathname === "/frame") {
          send(
            response,
            200,
            '<!doctype html><html lang="en"><body><p>Optional frame loaded</p></body></html>',
            {
              "content-type": "text/html; charset=utf-8",
              "x-opencookie-resource": "product-video",
            },
          );
          return;
        }
        send(response, 404, "Unknown tracker resource.");
        return;
      }

      if (requestedUrl.pathname === "/__opencookie/auto.iife.js") {
        send(response, 200, await localBundle(), {
          "content-type": "text/javascript; charset=utf-8",
          "x-opencookie-artifact": "packed-equivalent-auto-iife",
        });
        return;
      }

      const localModule = localModules.get(requestedUrl.pathname);
      if (localModule !== undefined) {
        send(response, 200, await readFile(localModule), {
          "content-type": "text/javascript; charset=utf-8",
          "x-opencookie-artifact": "packed-equivalent-esm",
        });
        return;
      }

      if (requestedUrl.pathname === PURPOSE_STORES_ROUTE) {
        send(
          response,
          200,
          await readFile(new URL("purpose-stores.html", fixtureRoot)),
          {
            "content-security-policy": PURPOSE_STORES_CSP,
            "content-type": "text/html; charset=utf-8",
          },
        );
        return;
      }

      if (requestedUrl.pathname === HOST_PREFIX_ROUTE) {
        send(
          response,
          200,
          await readFile(new URL("host-prefix.html", fixtureRoot)),
          { "content-type": "text/html; charset=utf-8" },
        );
        return;
      }

      if (requestedUrl.pathname === `${HOST_PREFIX_ROUTE}/installed.json`) {
        const loaded = await loadHostPrefix(response);
        if (loaded === undefined) return;
        send(response, 200, JSON.stringify(loaded.installedPolicy), {
          "content-type": "application/json; charset=utf-8",
        });
        return;
      }

      if (requestedUrl.pathname === `${HOST_PREFIX_ROUTE}/consent`) {
        const loaded = await loadHostPrefix(response);
        if (loaded === undefined) return;
        const result = loaded.reader.read(request.headers.cookie, {
          now: Date.now(),
        });
        send(
          response,
          200,
          JSON.stringify({
            cookieNames: cookieNames(request.headers.cookie),
            permittedPurposeIds: result.permittedPurposeIds,
            status: result.status,
          }),
          {
            "cache-control": "no-store",
            "content-type": "application/json; charset=utf-8",
          },
        );
        return;
      }

      if (requestedUrl.pathname === `${HOST_PREFIX_ROUTE}/plant`) {
        const label = requestedUrl.searchParams.get("label") ?? "";
        const value = requestedUrl.searchParams.get("value") ?? "";
        if (!PLANT_LABEL.test(label) || !COOKIE_VALUE.test(value)) {
          send(response, 400, "Invalid plant label or value.");
          return;
        }
        const domain = `Domain=${PLANT_HOST}; Path=/; Secure; SameSite=Lax`;
        send(response, 200, PLANT_PAGE, {
          "content-type": "text/html; charset=utf-8",
          "set-cookie": [
            `${HOST_PREFIX_KEY}=${value}; ${domain}`,
            `=${HOST_PREFIX_KEY}=${value}; ${domain}`,
            `${HOST_PREFIX_KEY}=${value}; Path=/; Secure; SameSite=Lax`,
            `${HOST_PREFIX_KEY}=${value}; Path=/; SameSite=Lax`,
            `oc_plant_${label}=1; Domain=${PLANT_HOST}; Path=/; SameSite=Lax`,
          ],
        });
        return;
      }

      if (requestedUrl.pathname === DELAYED_START_ROUTE) {
        send(
          response,
          200,
          await readFile(new URL("delayed-start.html", fixtureRoot)),
          { "content-type": "text/html; charset=utf-8" },
        );
        return;
      }

      if (requestedUrl.pathname === "/__own-requests") {
        send(
          response,
          200,
          await readFile(new URL("own-requests.html", fixtureRoot)),
          {
            "content-type": "text/html; charset=utf-8",
          },
        );
        return;
      }

      if (requestedUrl.pathname === FAILED_CORRECTION_ROUTE) {
        send(
          response,
          200,
          await readFile(new URL("failed-correction.html", fixtureRoot)),
          { "content-type": "text/html; charset=utf-8" },
        );
        return;
      }

      if (requestedUrl.pathname === ADS_DATA_REDACTION_ROUTE) {
        send(
          response,
          200,
          await readFile(new URL("ads-data-redaction.html", fixtureRoot)),
          { "content-type": "text/html; charset=utf-8" },
        );
        return;
      }

      if (requestedUrl.pathname === GTAG_STUB_ROUTE) {
        send(
          response,
          200,
          await readFile(new URL("gtag-stub.html", fixtureRoot)),
          { "content-type": "text/html; charset=utf-8" },
        );
        return;
      }

      if (requestedUrl.pathname === DELAYED_IMAGE_ROUTE) {
        await new Promise((resolve) => setTimeout(resolve, DELAYED_IMAGE_MS));
        if (response.destroyed) return;
        send(response, 200, PIXEL, { "content-type": "image/gif" });
        return;
      }

      const asset = await fixtureAsset(requestedUrl.pathname);
      if (asset !== undefined) {
        send(response, 200, asset, {
          "content-type": contentType(requestedUrl.pathname),
        });
        return;
      }

      let html = await readFile(new URL("index.html", fixtureRoot), "utf8");
      html = html.replaceAll(PUBLIC_CDN_URL, LOCAL_CDN_URL);
      html = html.replaceAll(
        "__OC_SERVER_GPC__",
        request.headers["sec-gpc"] === "1" ? "enabled" : "absent",
      );
      const storageRoute =
        requestedUrl.pathname === "/__storage/local" ||
        requestedUrl.pathname === "/__storage/cookie";
      const localIntegrity = storageRoute
        ? `sha384-${createHash("sha384")
            .update(await localBundle())
            .digest("base64")}`
        : undefined;
      html = renderStorageFixtureRoute(
        html,
        requestedUrl.pathname,
        localIntegrity,
      );
      if (requestedUrl.pathname === "/policy-v2") {
        html = html.replace(
          'data-oc-policy-version="policy-1"',
          'data-oc-policy-version="policy-2"',
        );
      }
      if (requestedUrl.pathname === "/short-expiry") {
        html = html
          .replace("<html ", '<html data-oc-expiry-ms="1000" ')
          .replace(
            'data-oc-policy-version="policy-1"',
            'data-oc-consent-duration-ms="1000" data-oc-policy-version="policy-1"',
          );
      }
      const strictCsp = requestedUrl.pathname === "/strict-csp";
      send(response, 200, html, {
        "content-type": "text/html; charset=utf-8",
        ...(strictCsp
          ? {
              "content-security-policy": [
                "default-src 'self'",
                "script-src 'self' 'nonce-fixture-nonce' http://tracker.plain-cdn.opencookie.test:4400",
                "style-src 'self' 'nonce-fixture-nonce'",
                "frame-src http://tracker.plain-cdn.opencookie.test:4400",
                "object-src 'none'",
                "base-uri 'none'",
                "frame-ancestors 'none'",
              ].join("; "),
            }
          : {}),
        "x-opencookie-cdn-substitution": "local",
      });
    } catch (error) {
      send(
        response,
        500,
        error instanceof Error ? error.message : "Fixture server failure.",
      );
    }
  });
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  import.meta.url === pathToFileURL(invokedPath).href
) {
  const port = Number.parseInt(process.env.PORT ?? "4510", 10);
  const server = createPlainFixtureServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `Plain CDN fixture listening on http://127.0.0.1:${String(port)}`,
    );
  });
}
