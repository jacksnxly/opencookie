# opencookie

## 0.5.0

### Minor Changes

- 503b9f9: Choose a look when you run `opencookie init`. Press Enter for the floating panel or use `--template panel|default|soft|minimal`. Fresh unattended command-line setups use panel. Bundlers get one CSS import, plain HTML gets a versioned link with integrity, and self-hosted sites get the CSS file too. Reruns keep the existing setup. When you name another look, init shows the current one and links to the guide on switching.
- 6a23596: `opencookie init` now adds OpenCookie first in an existing Nuxt modules list or Astro integrations list and preserves your other entries in order.
- 9ab12b7: Init follows a single local application module in Vite projects and names ambiguous matches before writing. It flags files that take priority over generated imports under the default build settings and recognizes hand edits in React, Vue and Next.js.
- 13cd45e: Init now sets up existing React, Vue and Next.js apps with routers, plugins and providers.

### Patch Changes

- 9b95703: Init gives project-specific retry instructions and flags hand wiring that lacks an imported value reference.
- 494b3b7: Keep Astro styles on client navigation and respect manual template changes on reruns. An interrupted first run can be finished by running init again, and a missing local stylesheet is restored when its bytes match the page. On a self-hosted site, init checks linked local stylesheets and loaders against the page and restores a missing starter demo script. Self-hosting ports that supply only the loader keep the built-in look when no template is specified. Supply `loadStylesheet` for a CSS template. Init uses UTF-8 text to verify local files when the port omits `readBytes`.
- Updated dependencies [4f65323]
- Updated dependencies [8bf3929]
- Updated dependencies [43a11af]
- Updated dependencies [f0926af]
  - @opencookie-dev/vanilla@0.8.0
  - @opencookie-dev/core@0.4.4

## 0.4.9

0.4.8 was not published to npm. This version carries its changes too.

### Patch Changes

- d1c9d8a: `opencookie findings storage` now reads a snapshot that holds an empty key, which browsers allow. It lists that key as `local:` or `session:`. Before, the command refused the whole snapshot and listed none of its keys.
- 494acb9: `opencookie evidence ingest` now reports a conflict when a receipt comes back under a stored idempotency key with other decisions. Before, it was counted as a duplicate and skipped, although a difference in any other field was refused.
- bbcb0db: `opencookie init` no longer reports a plain HTML page as unchanged when the `integrity` of its OpenCookie script is not the published one of that version. Browsers do not run such a script, so the banner never appeared. `init` now stops, changes nothing and names the right value.
- 916c23c: `opencookie init` no longer adds a second OpenCookie script to a plain HTML page that already has one, for example the snippet copied from the docs. It stops, changes nothing and says why.
- 64f3a44: Update `oxc-parser`, which `opencookie init` uses to read the files it edits, to 0.164.0.
- a4384c6: `opencookie findings` no longer mixes up two storage names. A key found in both local and session storage was listed once, for the store seen first, and so were two keys that differ only after a `?` or `#`. A decision about one of them also covered the other. Import your storage snapshot again to list a name that was missed.

  The operator console now says above each form which finding it is for, and records the decision for exactly that name. `findings list` and the console spell out characters in a name that cannot be seen, such as a line break.

- Updated dependencies [90fd99c]
- Updated dependencies [6d32076]
- Updated dependencies [daf7107]
- Updated dependencies [65c0570]
- Updated dependencies [65e2cce]
- Updated dependencies [94b6868]
- Updated dependencies [aa38c41]
- Updated dependencies [eed2ff3]
- Updated dependencies [0743e69]
- Updated dependencies [55f0f06]
- Updated dependencies [24dffea]
- Updated dependencies [93ce9f9]
- Updated dependencies [8bfce3f]
- Updated dependencies [c154aab]
- Updated dependencies [768f1b3]
- Updated dependencies [811a4c1]
- Updated dependencies [71f0689]
  - @opencookie-dev/vanilla@0.7.3
  - @opencookie-dev/core@0.4.3

## 0.4.8

0.4.7 was not published to npm. This version carries its changes too.

### Patch Changes

- 383c20b: Running `opencookie init` again on a plain HTML page whose `data-oc-*` settings or optional resources were edited now leaves the page as it is. Before, it stopped with a conflict. Another loader address, a script type under which the loader does not run, or a checksum other than this release's is still refused. On a page an earlier release set up, only the form of the checksum is checked.
- 3f3fcd8: Running `opencookie init` again on a plain HTML page that an earlier release set up now leaves the page as it is. Before, it stopped with a conflict because the version and checksum in the script tag had changed.
- Updated dependencies [3695059]
- Updated dependencies [a7e8373]
- Updated dependencies [5f55281]
- Updated dependencies [c07462b]
- Updated dependencies [6c51071]
- Updated dependencies [c07462b]
- Updated dependencies [dc4cb34]
- Updated dependencies [fbd4b12]
- Updated dependencies [49cb1c5]
- Updated dependencies [cf9c7b0]
- Updated dependencies [7588e0d]
- Updated dependencies [528e0ae]
- Updated dependencies [8f84ae9]
- Updated dependencies [cd86d39]
- Updated dependencies [b1b76f1]
- Updated dependencies [658b0e6]
- Updated dependencies [9cd9aaf]
  - @opencookie-dev/vanilla@0.7.2
  - @opencookie-dev/core@0.4.2

## 0.4.7

### Patch Changes

- `opencookie init` now pins the CDN drop-in to `@opencookie-dev/vanilla@0.7.1` and its integrity.
- Updated dependencies [94532cc]
- Updated dependencies [76a8d9a]
- Updated dependencies [b1216bd]
- Updated dependencies [11cea10]
- Updated dependencies [681e016]
- Updated dependencies [ae9d34f]
  - @opencookie-dev/core@0.4.1
  - @opencookie-dev/vanilla@0.7.1

## 0.4.6

### Patch Changes

- Updated dependencies [87e4e48]
- Updated dependencies [81965da]
- Updated dependencies [ef248cf]
- Updated dependencies [5f2f503]
- Updated dependencies [878be7b]
- Updated dependencies [a324868]
- Updated dependencies [0795bd4]
- Updated dependencies [ec1996d]
- Updated dependencies [e7c92c5]
- Updated dependencies [f34b32e]
- Updated dependencies [7399173]
- Updated dependencies [aa930be]
- Updated dependencies [be1516a]
- Updated dependencies [7e5116f]
- Updated dependencies [3d94b18]
- Updated dependencies [6f7b516]
- Updated dependencies [8ba5c2d]
- Updated dependencies [48e6141]
- Updated dependencies [41a0e2f]
  - @opencookie-dev/core@0.4.0
  - @opencookie-dev/vanilla@0.7.0

## 0.4.5

### Patch Changes

- 2a2e0a2: Update `oxc-parser`, which `opencookie init` uses to read the files it edits, to 0.160.0.
- 4f136f7: Update `semver`, which `opencookie init` uses to check the framework version a project declares, to 7.8.6.
- Updated dependencies [184e9fc]
- Updated dependencies [655c09e]
- Updated dependencies [f267fcd]
- Updated dependencies [d69a2ea]
- Updated dependencies [dfae9a7]
- Updated dependencies [dfae9a7]
- Updated dependencies [be847e3]
- Updated dependencies [8d521c5]
- Updated dependencies [40b31cf]
  - @opencookie-dev/core@0.3.0
  - @opencookie-dev/vanilla@0.6.0

## 0.4.4

### Patch Changes

- `opencookie init` now pins the CDN drop-in to `@opencookie-dev/vanilla@0.5.1` and its integrity.
- Updated dependencies [3da7c1d]
  - @opencookie-dev/vanilla@0.5.1

## 0.4.3

### Patch Changes

- `opencookie init` now pins the CDN drop-in to `@opencookie-dev/vanilla@0.5.0` and its integrity.
- Updated dependencies [fff0a8c]
- Updated dependencies [abb61ba]
- Updated dependencies [fc447e4]
- Updated dependencies [08b0819]
- Updated dependencies [db0113e]
- Updated dependencies [127c39c]
- Updated dependencies [7083db1]
- Updated dependencies [adbeaaf]
- Updated dependencies [b1b1c73]
- Updated dependencies [0522b13]
  - @opencookie-dev/core@0.2.5
  - @opencookie-dev/vanilla@0.5.0

## 0.4.2

### Patch Changes

- 63cc9b8: Update `parse5` to 8.1.1, which fixes parser crashes and very slow parses on malformed HTML.
- 4a088ed: `opencookie init` now wires SvelteKit 3 apps, which no longer provide the `$lib` alias.

## 0.4.1

### Patch Changes

- Accept Next.js 15 as a peer of `@opencookie-dev/next`; every `pnpm verify` runs a fresh Next.js 15.5.9 App Router app beside both routers on 16.3.2.

  When `opencookie init` cannot install its packages, the error names every file init still has to create, including the record, and says to run init again.

  A generated starter policy or resource policy names each issue's code and path when it is invalid.

  The browser binding's mount accepts banner links and the launcher option, and refuses a link that could run script before anything mounts.

  The banner's choices come before its links in the DOM.

  The save-failure notice is drawn as a card.

  `googleConsentMode.command` is required, the default tokens live on `:where(.oc-root)`, and a presented category without a label shows its id.

  The soft and minimal templates give the banner links their own row below the choices under 52.5rem.

- Updated dependencies [1a221ff]
- Updated dependencies [e087b88]
- Updated dependencies [48793ab]
  - @opencookie-dev/vanilla@0.4.0
  - @opencookie-dev/core@0.2.4

## 0.4.0

### Minor Changes

- Playwright recordings, browser names, and `init` on an existing Next.js layout.

  - `findings session` and `findings check` read a later navigation in the same
    tab as a page, not as an embedded frame. Playwright records one page per
    tab, so every later navigation used to be imported as an `iframe` finding.
    This changes what such a recording imports.
  - `--browser` takes the browser's name with or without its version, so
    `--browser chromium` is accepted for a recording made in Chromium.
  - A recording with malformed request headers is still scanned.
  - `init` on a Next.js App Router layout it cannot rewrite says what to add by
    hand, and accepts the layout once `<OpenCookieRoot>` wraps the page inside
    `<body>`.
  - New projects are scaffolded with `@opencookie-dev/vanilla` 0.3.0 and its new
    default look.

### Patch Changes

- Updated dependencies
  - @opencookie-dev/vanilla@0.3.0

## 0.3.1

### Patch Changes

- Findings that match what a site really sends, and a doctor that agrees with the check.

  - `findings session --same-origin` imports a site's own requests too, so an
    analytics vendor's events through a first-party relay can be decided, and
    `findings check` fails when a relay decided as optional loads in a rejected
    recording. A site's own undecided requests never fail the check.
  - An import reports what is new and what is still unclassified, instead of the
    inventory's size.
  - The inventory keeps addresses without their query string or fragment, which
    can carry tokens. Existing inventories match as before.
  - A Playwright recording's later page loads are pages, not frames.
  - `doctor` counts a finding a decision already covers as classified, as
    `findings check` does, and finds a policy installed with `--out`, as JSON or
    as a module.

- Updated dependencies
  - @opencookie-dev/vanilla@0.2.5

## 0.3.0

### Minor Changes

- A stricter release check, and publications that keep what they carry.

  - **Breaking:** `findings check` now also exits non-zero when a recording holds
    a resource with no decision. Classify each one, necessary or optional, before
    using the check as a release gate.
  - `findings session` and `findings check` skip a cookie entry whose name is not
    an RFC 6265 cookie name and say so, such as the fragment WebKit's recorder
    makes by splitting a `Set-Cookie` header at the comma in its date.
  - `policy rollback` restores the plain-language terms and lawful bases the
    restored publication carried. Roll back again to repair an earlier rollback.
  - `policy publish` keeps the authored category order and accepts a reordering
    of the live policy under its version.

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @opencookie-dev/core@0.2.3
  - @opencookie-dev/vanilla@0.2.4

## 0.2.3

### Patch Changes

- Checks for a custom integration and a varying path.

  - `opencookie policy install --out <file>.json` writes the live policy and its
    identity as JSON for a custom programmatic integration, and
    `opencookie doctor --bundle <file>` reports whether a built bundle carries the
    live publication's identity.
  - `opencookie findings classify --match <pattern>` records a pattern for a path
    segment that varies, such as a cache-busting hash, and `findings check`
    matches through it.
  - A file outside the project is named as refused, not unreadable.
  - `policy preview` and the published declaration show category labels and
    every language, and a term naming a category is refused with the place its
    heading belongs.

- Updated dependencies
- Updated dependencies
  - @opencookie-dev/core@0.2.2
  - @opencookie-dev/vanilla@0.2.3

## 0.2.2

### Patch Changes

- `opencookie init` pins the 0.2.2 drop-in and its integrity.
- Updated dependencies
- Updated dependencies
  - @opencookie-dev/core@0.2.1
  - @opencookie-dev/vanilla@0.2.2

## 0.2.1

### Patch Changes

- Fixes from an independent review of 0.2.0.

  - The CLI refuses unknown options, and reads `--cwd <dir>` and `--cwd=<dir>`
    alike. Before, a mistyped option was ignored, and `--cwd=<dir>` ran the
    command in the current directory.
  - A changed policy cannot be published under the version that is already live.
    `opencookie doctor` compares the installed policy's content, not only its
    version.
  - A date-only `--until` includes the whole day.
  - The CLI never writes consent evidence into a plain-HTML web root, and
    `opencookie doctor` reports evidence that is already there.
  - The operator console refuses a sign-in posted from another site, and does not
    carry an erased visitor's id into its redirect.
  - `opencookie evidence retain` names the earlier exports that still hold what it
    removed.

- Updated dependencies
  - @opencookie-dev/vanilla@0.2.1

## 0.2.0

### Minor Changes

- Fixes from an independent review of 0.1.0.

  - A withdrawal in one tab now reloads the site's other open tabs, on every entry
    point.
  - A privacy-signal restriction is shown as blocked, not as a grant.
  - The first-visit bar can be dismissed without deciding. It keeps focused
    content visible, and reflows at 200 and 400 per cent zoom.
  - The drop-in speaks German with `data-oc-locale="de"`, and the interface
    declares the language of its copy.
  - The drop-in starts once when loaded twice, and one bad resource declaration no
    longer removes the banner.
  - A failed granular save can be retried.
  - The CLI refuses a flag value that looks like a flag, an unsafe publication id,
    a policy the configuration cannot load, and an install on plain HTML that
    would change nothing.
  - The CLI also refuses to replace files it did not write, recovers a lock whose
    command stopped, and keeps each site's policy module its own.
  - The operator console refuses weak tokens and slows repeated guesses. It keeps
    exports of personal data inside the site's data directory, and names the
    exports that still hold an erased visitor.
  - **Breaking:** `@opencookie-dev/nuxt` and `opencookie init` support Nuxt 4 only.
    Nuxt 3 reached end of life on 2026-07-31.

### Patch Changes

- Updated dependencies
  - @opencookie-dev/core@0.2.0
  - @opencookie-dev/vanilla@0.2.0

## 0.1.1

### Patch Changes

- Depend on the published `@opencookie-dev/core` and `@opencookie-dev/vanilla` packages. `opencookie@0.1.0` declared the `@opencookie/*` scope, which was never published, so it cannot be installed; use 0.1.1 or later.
