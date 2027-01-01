# Documentation site tooling

Accessed 2026-08-22.

## Versions

- Astro `7.4.12` is the current npm `latest` release, verified through the [official npm registry metadata](https://registry.npmjs.org/astro/7.4.12).
- `@astrojs/starlight` `0.43.1` is the pinned release, verified through the [official npm registry metadata](https://registry.npmjs.org/@astrojs%2fstarlight/0.43.1).
- The site uses the exact versions above. It does not use a floating range.

## Primary implementation sources

- [Starlight manual setup](https://starlight.astro.build/manual-setup/) documents the integration, `docsLoader`, `docsSchema`, and file-routed content structure.
- [Starlight configuration reference](https://starlight.astro.build/reference/configuration/) documents the title, description, sidebar, custom CSS, logo, head, and credit options used by the site.
- [Starlight CSS and styling guide](https://starlight.astro.build/guides/css-and-tailwind/) documents custom CSS and theme token overrides.
- [Starlight customization guide](https://starlight.astro.build/guides/customization/) documents component and visual customization while retaining Starlight navigation.
- [Starlight sidebar guide](https://starlight.astro.build/guides/sidebar/) documents explicit sidebar groups and internal slugs.
- [Astro content collections](https://docs.astro.build/en/guides/content-collections/) documents build-time content loaders and schema validation.
- [Astro CLI reference](https://docs.astro.build/en/reference/cli-reference/#astro-check) documents the `astro check` validation used before every build.
- [Nuxt 3 guide](https://nuxt.com/docs/3.x/guide) states that Nuxt 3 reached end of life on 31 July 2026 and no longer receives bug fixes or security patches. The quick start repeats this upstream caveat.
- [Google Consent Mode overview](https://developers.google.com/tag-platform/security/concepts/consent-mode) distinguishes Basic mode, where tags remain blocked until interaction, from Advanced mode, where tags load and may send cookieless measurements under denied defaults.

## Deterministic documentation contract

Every displayed code example is referenced with `RunnableSample`. Its source lives in `apps/docs/samples`, declares a realistic `docs:consumer-path`, and exports `run()`. The verifier rejects unsupported code renderers, extracts only the user-visible region into a clean consumer tree, typechecks that extracted module independently, typechecks the complete harness, executes every sample, and rejects unreferenced sample files. HTML markup is extracted at its consumer path and exercised by its DOM harness.

The API index is generated from the committed API Extractor snapshots by `scripts/verify-docs-generate-api.mjs`. A stale generated page fails verification.

After the static build, `scripts/verify-docs.mjs` crawls built `href` and `src` attributes. Missing local routes, assets, or fragments fail the gate. External links are preserved but are not fetched during the local build.

The playground uses browser-local state and makes no external request.

## Lockfile scope

The workspace root `pnpm-lock.yaml` is the only lockfile.

## Deployment

Cloudflare Pages builds and serves the site at `https://docs.opencookie.dev`
from the `main` branch. The repository holds no deploy credentials; the
project is connected to GitHub in the Cloudflare dashboard.

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Framework preset | None |
| Root directory | empty (the repository root) |
| Build command | `pnpm install --frozen-lockfile --filter @opencookie-dev/docs... && pnpm --filter @opencookie-dev/core --filter @opencookie-dev/vanilla build && pnpm --filter @opencookie-dev/docs build` |
| Build output directory | `apps/docs/dist` |
| Environment variable `NODE_VERSION` | `24.19.0` |
| Environment variable `PNPM_VERSION` | `11.29.0` |
| Environment variable `SKIP_DEPENDENCY_INSTALL` | `1` |
| Preview branches | None |

The build command installs the docs app and its workspace dependencies. It
builds core and vanilla before generating the API page from the committed API
reports, type-checking the site and producing the static files. On Node
`24.19.0`, a fresh checkout with a warm pnpm store took about 40 seconds.
Downloading dependencies from scratch can add time.
`SKIP_DEPENDENCY_INSTALL` stops Pages from installing the whole workspace
first. Add the custom domain under the project's **Custom domains** tab;
because the zone is on Cloudflare, Pages creates the CNAME record itself.
Sources: [build image](https://developers.cloudflare.com/pages/configuration/build-image/),
[monorepos](https://developers.cloudflare.com/pages/configuration/monorepos/),
[custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/),
[branch build controls](https://developers.cloudflare.com/pages/configuration/branch-build-controls/).


## Landing page

`apps/site` builds the static landing page for `https://opencookie.dev`.
From the repository root, run `pnpm install --frozen-lockfile`, build core and
vanilla as above, then run `pnpm --filter @opencookie-dev/site build`.
Upload `apps/site/dist` as its own Cloudflare Pages project. The build writes
the same base security headers as the guides and adds the page’s CSP hashes.
The docs verification step also builds and verifies the landing page against
`apps/docs/dist`. After changing the landing page’s preview design, run
`node scripts/generate-site-preview.mjs` after building the site and commit
`apps/site/public/preview.png`.

### Matinee type

The landing page ships just the Fraunces glyphs used by the Matinee masthead,
three film titles, and window title. The supplied source file is byte-identical
to `files/fraunces-latin-wght-normal.woff2` in
`@fontsource-variable/fraunces@6.0.3`. Its OFL text is in
`apps/site/public/fonts/OFL-fraunces.txt`. From the repository root, with the
source available as `$FRAUNCES_SOURCE`, reproduce the subset with:

```sh
python3 -m venv .cache/fraunces
.cache/fraunces/bin/pip install 'fonttools[woff]==4.62.1'
.cache/fraunces/bin/pyftsubset "${FRAUNCES_SOURCE:?}" \
  --text='Matinee The last orbit Up another floor Low water Your visit. Your choice.' \
  --flavor=woff --output-file=apps/site/public/fonts/fraunces-cinema.woff
```

The page preloads the subset and uses an optional font face so the browser can
keep the fallback for that visit if the font arrives late.
