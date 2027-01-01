import { defineConfig } from "astro/config";
import { createHash } from "node:crypto";
import { cp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const docsPublic = new URL("../docs/public/", import.meta.url);

const hashes = (page, pattern) =>
  [...page.matchAll(pattern)].map(
    ([, content]) =>
      `'sha256-${createHash("sha256").update(content).digest("base64")}'`,
  );

export default defineConfig({
  site: "https://opencookie.dev",
  output: "static",
  build: { inlineStylesheets: "never" },
  integrations: [
    {
      name: "site-assets-and-headers",
      hooks: {
        "astro:server:setup": ({ server }) => {
          server.middlewares.use((request, response, next) => {
            const pathname = new URL(request.url, "http://localhost").pathname;
            const type =
              pathname === "/favicon.svg"
                ? "image/svg+xml"
                : /^\/demo\/[a-z]+[.]js$/u.test(pathname)
                  ? "text/javascript"
                  : null;
            if (!type) return next();
            readFile(new URL(pathname.slice(1), docsPublic)).then(
              (bytes) => {
                response.writeHead(200, { "content-type": type });
                response.end(bytes);
              },
              () => next(),
            );
          });
        },
        "astro:build:done": async ({ dir }) => {
          const output = fileURLToPath(dir);
          for (const file of ["demo", "favicon.svg", "fonts"]) {
            await cp(new URL(file, docsPublic), join(output, file), {
              recursive: true,
            });
          }
          const pages = await Promise.all(
            (await readdir(output, { recursive: true }))
              .filter((name) => name.endsWith(".html"))
              .map((name) => readFile(join(output, name), "utf8")),
          );
          const scripts = new Set(
            pages.flatMap((page) =>
              hashes(
                page,
                /<script\b(?![^>]*\b(?:src|type="text\/plain")\s*[=>])[^>]*>([^]*?)<\/script>/gu,
              ),
            ),
          );
          const styles = new Set(
            pages.flatMap((page) =>
              hashes(page, /<style\b[^>]*>([^]*?)<\/style>/gu),
            ),
          );
          const csp = [
            "default-src 'none'",
            "base-uri 'none'",
            "frame-ancestors 'none'",
            "form-action 'none'",
            "script-src 'self' " + [...scripts].join(" "),
            "style-src 'self' " + [...styles].join(" "),
            "font-src 'self'",
            "img-src 'self'",
          ];
          const headers = await readFile(
            new URL("_headers", docsPublic),
            "utf8",
          );
          await writeFile(
            join(output, "_headers"),
            `${headers.trimEnd()}\n  Content-Security-Policy: ${csp.join("; ")}\n`,
          );
        },
      },
    },
  ],
});
