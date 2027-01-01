# Releasing

How maintainers publish OpenCookie to npm. Contributors don't need this file:
a changeset in your pull request is all a release needs from you.

## 1. Cut the candidate

- [ ] `pnpm verify` passed on `main` at the commit you are about to cut.
- [ ] Run `pnpm version-packages` to apply the pending changesets, review the
  version bumps and changelogs, and commit them. That commit is the
  candidate `C`.
- [ ] When vanilla's version moves, run `node scripts/rebind-cdn-sri.mjs`
  before that commit. It moves every build pin to the new version and removes
  the line in `packages/adapters/vanilla/README.md` that says `main` is ahead
  of the latest release; a re-pin between releases adds that line back. The
  docs snippets stay on the last published release until section 4.
- [ ] When vanilla's version moves, `opencookie` moves too: `init` writes that
  exact version into plain HTML pages. If no pending changeset names it, add one.
- [ ] Pack every package that changes with `pnpm pack` (never `npm pack`: it
  leaves `workspace:^` specifiers in the manifest) into
  `artifacts/release-<version>-candidate-<C>/`.
- [ ] Write the candidate record `.release/candidate-<C>/candidate-manifest.json`.
  `.release/` is a local folder that git ignores, and it holds exactly one
  `candidate-*` folder at a time. `pnpm verify:candidate` checks the commit,
  tree, lockfile and drop-in fields against the repository
  (`scripts/verify-candidate-manifest-lib.mjs`); the package entries are the
  record you publish from:

  ```json
  {
    "candidate": { "commit": "<C>", "tree": "<git rev-parse C^{tree}>", "frozen": false },
    "toolchain": { "lockfile_sha256": "<sha256 of pnpm-lock.yaml>" },
    "artifacts": {
      "drop_in": {
        "file": "packages/adapters/vanilla/dist/auto.iife.js",
        "sha256": "<sha256 of the built file>",
        "integrity": "<sha384 SRI hash>",
        "gzip_bytes": 0,
        "raw_bytes": 0
      },
      "packages": {
        "<tarball file name>": { "integrity": "<sha512 from pnpm pack>", "bytes": 0, "sha256": "<sha256>" }
      }
    }
  }
  ```
- [ ] Generate the SBOM:
  `node scripts/generate-sbom.mjs artifacts/release-<version>-candidate-<C> .release/candidate-<C>/sbom.spdx.json`.

## 2. Gates on `C`

- [ ] Run the release tier in the pinned Playwright container, the same image
  CI uses, with the candidate record copied into that checkout's `.release/`:
  `node scripts/verify-tier.mjs release --skip cdn-performance`. It must end
  with `VERIFY release PARTIAL` and skip only `cdn-performance`.
  CI can run the same tier instead: push `C` to a branch of its own, such as
  `release/<version>-gates`, and start the CI workflow there by hand
  (`gh workflow run ci.yml --ref release/<version>-gates`). Every job must
  pass: `release-gates` leaves the mutation step to the `release-mutation-part`
  jobs, and `release-mutation` holds their common score to the minimum. The
  release jobs skip `candidate`, which section 1 ran, and `cdn-performance`.
  Never start it on `main`, which can move past `C` while the gates run.
- [ ] Run the timing-bound step on a quiet desktop machine:
  `node scripts/verify-tier.mjs release --only cdn-performance`.
- [ ] Check choices in every kind of region, with storage full, blocked,
  private and shared by tabs, on the packed tarballs in three browsers. All
  108 checks must pass:
  `pnpm verify:regions --tarballs artifacts/release-<version>-candidate-<C>`.
- [ ] Review the release diff since the last tag and settle every finding.

## 3. Publish

- [ ] Log in once for this release with a session file outside the
  repository, so neither `~/.npmrc` nor a project `.npmrc` is used:
  `npm login --registry https://registry.npmjs.org/ --userconfig <session file>`.
  Never print, copy or commit that file.
- [ ] For each tarball, in dependency order (core, then vanilla, then the
  other adapters, then `opencookie`):
  `npm publish <tarball> --access public --tag latest --registry https://registry.npmjs.org/ --userconfig <session file>`.
- [ ] Right after the last publish, run `npm logout` with the same
  `--userconfig`, then delete the session file. Every other npm call uses
  `--userconfig /dev/null`.
- [ ] Never publish from a checkout with uncommitted changes, and never
  publish a tarball other than the recorded one.

## 4. Verify what was published

- [ ] Download each tarball back from the registry and confirm it is
  byte-identical to the recorded one. Check that `latest` points at the new
  versions.
- [ ] Install from a fresh cache and confirm the recorded integrities.
- [ ] jsDelivr serves the drop-in with the documented SRI hash.
- [ ] Once jsDelivr serves the drop-in, run
  `node scripts/record-released-cdn.mjs <version> --integrity sha384-…`
  with the recorded integrity and merge the change, so the docs show the new
  release's snippet and a later `init` knows its checksum.
- [ ] After tagging `C` locally for vanilla, run `node scripts/record-site-facts.mjs <run id> --version <vanilla version>` to update `apps/site/facts.json` and set the matching CLI pin in `apps/docs/src/start/install.ts` alongside `apps/docs/released-cdn.json`.
- [ ] A site made by `npx opencookie@<version> init --yes` works in Chromium,
  Firefox and WebKit: reject keeps optional scripts unrequested, and accept
  loads them. On plain HTML without `--self-host`, check that the panel appears
  with its stylesheet loaded from the CDN.

## 5. Close

- [ ] Tag `C` for any published package still missing its tag (`<package>@<version>`), push the
  tags, and create the GitHub release from the changelogs.
- [ ] Set `candidate.frozen` to `true` and rename the record folder to
  `released-candidate-<C>`. Keep it with the tarballs: it is the only record
  of what was published.
- [ ] Set `RELEASED_SIZES` in `scripts/verify-core-consumer-sizes-lib.mjs` to
  the published sizes. `node scripts/verify-released-sizes.mjs <vanilla version>
  <core version>` measures the npm tarballs, and passes once they match.

OpenCookie is a technical tool, not legal advice.
