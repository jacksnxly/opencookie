import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { afterEach, describe, it } from "node:test";
import tls from "node:tls";

import { createForwardProxy } from "./forward-proxy.mjs";
import { createTestCertificate } from "./test-certificate.mjs";

const servers = new Set();

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.add(server);
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

async function close(server) {
  if (!server.listening) return;
  server.closeAllConnections();
  server.close();
  await once(server, "close");
}

function requestThrough(proxyPort, targetUrl, body = "") {
  return new Promise((resolve, reject) => {
    let targetHost = "app.plain-cdn.opencookie.test:4400";
    try {
      targetHost = new URL(targetUrl).host;
    } catch {
      // Keep a valid Host header so the proxy itself receives malformed paths.
    }
    const request = http.request(
      {
        headers: {
          "content-type": "text/plain",
          host: targetHost,
        },
        host: "127.0.0.1",
        method: body.length === 0 ? "GET" : "POST",
        path: targetUrl,
        port: proxyPort,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            body: Buffer.concat(chunks).toString("utf8"),
            headers: response.headers,
            statusCode: response.statusCode,
          });
        });
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

afterEach(async () => {
  await Promise.all([...servers].map(close));
  servers.clear();
});

describe("local E2E forward proxy", () => {
  it("forwards real request and response bytes while preserving the test host", async () => {
    const backend = http.createServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        response.writeHead(201, {
          "content-type": "application/json",
          "x-fixture-backend": "plain-cdn",
        });
        response.end(
          JSON.stringify({
            body: Buffer.concat(chunks).toString("utf8"),
            host: request.headers.host,
            path: request.url,
          }),
        );
      });
    });
    const backendPort = await listen(backend);
    const proxy = createForwardProxy({
      targets: {
        "app.plain-cdn.opencookie.test": `http://127.0.0.1:${backendPort}`,
      },
    });
    const proxyPort = await listen(proxy);

    const result = await requestThrough(
      proxyPort,
      "http://app.plain-cdn.opencookie.test:4400/consent?run=42",
      "real-body",
    );

    assert.equal(result.statusCode, 201);
    assert.equal(result.headers["x-fixture-backend"], "plain-cdn");
    assert.deepEqual(JSON.parse(result.body), {
      body: "real-body",
      host: "app.plain-cdn.opencookie.test:4400",
      path: "/consent?run=42",
    });
  });

  it("rejects unknown, non-test, and malformed destinations without forwarding", async () => {
    const proxy = createForwardProxy({ targets: {} });
    const proxyPort = await listen(proxy);

    for (const target of [
      "http://unknown.opencookie.test:4400/",
      "http://example.com/",
      "/relative-path",
    ]) {
      const result = await requestThrough(proxyPort, target);
      assert.equal(result.statusCode, 421);
    }
  });
});

function connectThrough(proxyPort, authority) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1",
      method: "CONNECT",
      path: authority,
      port: proxyPort,
    });
    request.on("connect", (response, socket) => {
      if (response.statusCode !== 200) socket.destroy();
      resolve({ socket, statusCode: response.statusCode });
    });
    request.on("error", reject);
    request.end();
  });
}

async function requestOverTunnel(socket, { host, path }) {
  const secure = tls.connect({
    ALPNProtocols: ["http/1.1"],
    rejectUnauthorized: false,
    servername: host,
    socket,
  });
  await once(secure, "secureConnect");
  const certificate = secure.getPeerCertificate();
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        createConnection: () => secure,
        headers: { host },
        method: "GET",
        path,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          secure.destroy();
          resolve({
            body: Buffer.concat(chunks).toString("utf8"),
            certificate,
            headers: response.headers,
            statusCode: response.statusCode,
          });
        });
      },
    );
    request.on("error", reject);
    request.end();
  });
}

describe("local E2E forward proxy over HTTPS", () => {
  it("tunnels CONNECT for a proxied test host through TLS to its loopback target", async () => {
    const backend = http.createServer((request, response) => {
      response.writeHead(201, {
        "content-type": "application/json",
        "x-fixture-backend": "plain-cdn",
      });
      response.end(
        JSON.stringify({
          host: request.headers.host,
          method: request.method,
          path: request.url,
        }),
      );
    });
    const backendPort = await listen(backend);
    const certificate = await createTestCertificate({
      hostnames: ["app.plain-cdn.opencookie.test"],
    });
    const proxy = createForwardProxy({
      targets: {
        "app.plain-cdn.opencookie.test": `http://127.0.0.1:${backendPort}`,
      },
      tls: certificate,
    });
    const proxyPort = await listen(proxy);

    const tunnel = await connectThrough(
      proxyPort,
      "app.plain-cdn.opencookie.test:443",
    );
    assert.equal(tunnel.statusCode, 200);
    const result = await requestOverTunnel(tunnel.socket, {
      host: "app.plain-cdn.opencookie.test",
      path: "/__host-prefix/consent?run=7",
    });

    assert.equal(result.statusCode, 201);
    assert.equal(result.headers["x-fixture-backend"], "plain-cdn");
    assert.deepEqual(JSON.parse(result.body), {
      host: "app.plain-cdn.opencookie.test",
      method: "GET",
      path: "/__host-prefix/consent?run=7",
    });
    assert.match(
      result.certificate.subjectaltname,
      /\bDNS:app\.plain-cdn\.opencookie\.test\b/u,
    );
  });

  it("refuses CONNECT to a host or port it does not proxy, and any CONNECT without a certificate", async () => {
    const certificate = await createTestCertificate({
      hostnames: ["app.plain-cdn.opencookie.test"],
    });
    const target = "http://127.0.0.1:9";
    const secured = createForwardProxy({
      targets: { "app.plain-cdn.opencookie.test": target },
      tls: certificate,
    });
    const securedPort = await listen(secured);
    for (const authority of [
      "unknown.opencookie.test:443",
      "example.com:443",
      "app.plain-cdn.opencookie.test:8443",
      "127.0.0.1:443",
    ]) {
      const tunnel = await connectThrough(securedPort, authority);
      assert.equal(tunnel.statusCode, 421, authority);
    }

    const plain = createForwardProxy({
      targets: { "app.plain-cdn.opencookie.test": target },
    });
    const plainPort = await listen(plain);
    const tunnel = await connectThrough(
      plainPort,
      "app.plain-cdn.opencookie.test:443",
    );
    assert.equal(tunnel.statusCode, 405);
  });

  it("refuses a tunneled request whose Host names another host than its tunnel", async () => {
    let forwarded = 0;
    const backend = http.createServer((_request, response) => {
      forwarded += 1;
      response.end("reached");
    });
    const backendPort = await listen(backend);
    const certificate = await createTestCertificate({
      hostnames: [
        "app.plain-cdn.opencookie.test",
        "shop.plain-cdn.opencookie.test",
      ],
    });
    const proxy = createForwardProxy({
      targets: {
        "app.plain-cdn.opencookie.test": `http://127.0.0.1:${backendPort}`,
        "shop.plain-cdn.opencookie.test": `http://127.0.0.1:${backendPort}`,
      },
      tls: certificate,
    });
    const proxyPort = await listen(proxy);

    const tunnel = await connectThrough(
      proxyPort,
      "app.plain-cdn.opencookie.test:443",
    );
    assert.equal(tunnel.statusCode, 200);
    const result = await requestOverTunnel(tunnel.socket, {
      host: "shop.plain-cdn.opencookie.test",
      path: "/",
    });

    assert.equal(result.statusCode, 421);
    assert.equal(forwarded, 0);
  });
});
