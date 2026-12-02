import http from "node:http";
import tls from "node:tls";

const RESERVED_HOST_SUFFIX = ".opencookie.test";
const TUNNEL_PORT = "443";
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function normalizedTargets(configuredTargets) {
  const targets = new Map();
  for (const [configuredHostname, configuredTarget] of Object.entries(
    configuredTargets,
  )) {
    const hostname = configuredHostname.toLowerCase();
    if (!hostname.endsWith(RESERVED_HOST_SUFFIX) || hostname.includes(":")) {
      throw new TypeError(
        `Forward proxy hostname must be a reserved OpenCookie test host: ${configuredHostname}`,
      );
    }
    const target = new URL(configuredTarget);
    if (target.protocol !== "http:" || target.hostname !== "127.0.0.1") {
      throw new TypeError(
        `Forward proxy target must use loopback HTTP: ${configuredTarget}`,
      );
    }
    if (target.pathname !== "/" || target.search || target.hash) {
      throw new TypeError(
        `Forward proxy target cannot contain a path, query, or fragment: ${configuredTarget}`,
      );
    }
    targets.set(hostname, target);
  }
  return targets;
}

function forwardedHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) =>
        value !== undefined && !HOP_BY_HOP_HEADERS.has(name.toLowerCase()),
    ),
  );
}

function reject(response, statusCode, message) {
  response.writeHead(statusCode, {
    "content-type": "text/plain; charset=utf-8",
  });
  response.end(message);
}

function tunnelSecureContext(options) {
  if (options === undefined) return undefined;
  const { cert, key } = options ?? {};
  if (
    typeof cert !== "string" ||
    cert === "" ||
    typeof key !== "string" ||
    key === ""
  ) {
    throw new TypeError(
      "Forward proxy tls needs a non-empty certificate and key.",
    );
  }
  return tls.createSecureContext({ cert, key });
}

/**
 * Creates a loopback-only HTTP forward proxy for reserved `.test` origins.
 * With `tls` ({ cert, key }), CONNECT to a proxied host on port 443 opens a
 * TLS tunnel served by the same handler; without it, CONNECT is refused.
 * The caller owns listening and closing the returned server.
 */
export function createForwardProxy({
  targets: configuredTargets,
  tls: tlsOptions,
}) {
  const targets = normalizedTargets(configuredTargets);
  const secureContext = tunnelSecureContext(tlsOptions);
  // The host each decrypted tunnel socket was opened for.
  const tunnelHosts = new WeakMap();
  const server = http.createServer((request, response) => {
    const tunnelHost = tunnelHosts.get(request.socket);
    let hostname;
    let path;
    if (tunnelHost === undefined) {
      let requestedUrl;
      try {
        requestedUrl = new URL(request.url ?? "");
      } catch {
        reject(response, 421, "Absolute reserved test URL required.");
        return;
      }
      hostname = requestedUrl.hostname.toLowerCase();
      if (requestedUrl.protocol !== "http:") {
        reject(response, 421, "Unknown reserved test origin.");
        return;
      }
      path = `${requestedUrl.pathname}${requestedUrl.search}`;
    } else {
      const requestedHost = (request.headers.host ?? "").toLowerCase();
      const requestPath = request.url ?? "";
      if (
        !requestPath.startsWith("/") ||
        requestPath.startsWith("//") ||
        (requestedHost !== tunnelHost &&
          requestedHost !== `${tunnelHost}:${TUNNEL_PORT}`)
      ) {
        reject(response, 421, "Request does not match its tunnel.");
        return;
      }
      hostname = tunnelHost;
      path = requestPath;
    }

    const target = targets.get(hostname);
    if (!hostname.endsWith(RESERVED_HOST_SUFFIX) || target === undefined) {
      reject(response, 421, "Unknown reserved test origin.");
      return;
    }

    const upstream = http.request(
      {
        headers: forwardedHeaders(request.headers),
        host: target.hostname,
        method: request.method,
        path,
        port: target.port,
      },
      (upstreamResponse) => {
        response.writeHead(
          upstreamResponse.statusCode ?? 502,
          forwardedHeaders(upstreamResponse.headers),
        );
        upstreamResponse.pipe(response);
      },
    );

    upstream.on("error", () => {
      if (!response.headersSent) {
        reject(response, 502, "Fixture server unavailable.");
      } else {
        response.destroy();
      }
    });
    request.on("aborted", () => upstream.destroy());
    request.pipe(upstream);
  });

  server.on("connect", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (secureContext === undefined) {
      socket.end(
        "HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n",
      );
      return;
    }
    const authority = (request.url ?? "").toLowerCase();
    const split = authority.lastIndexOf(":");
    const host = split === -1 ? authority : authority.slice(0, split);
    const port = split === -1 ? "" : authority.slice(split + 1);
    if (port !== TUNNEL_PORT || !targets.has(host)) {
      socket.end(
        "HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\n\r\n",
      );
      return;
    }
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) socket.unshift(head);
    const secure = new tls.TLSSocket(socket, {
      ALPNProtocols: ["http/1.1"],
      isServer: true,
      secureContext,
    });
    secure.on("error", () => secure.destroy());
    tunnelHosts.set(secure, host);
    server.emit("connection", secure);
  });
  return server;
}
