# @opencookie-dev/core

## 0.3.0

### Minor Changes

- dfae9a7: A site can now name regions as opt-out. `createOpenCookie` takes `regionProfile`, with `optOutRegions`, `optOutPurposeIds` and the visitor's `region` as the site's server decided it. In a listed region, after a successful read that finds no stored record and before any choice on the page, the named purposes run until the visitor objects, with the new effective-access basis `"opt-out-region"` (never `"explicit-consent"`). Global Privacy Control, wired to those purposes, blocks them and their dependants (`createConsentCookieReader` takes either `globalPrivacyControl` for each of them, which throws a `TypeError` at creation when it leaves one out, or `privacyRestrictions` with each read, which throws a `TypeError` when a read leaves it out, and without `globalPrivacyControl` it ignores `Sec-GPC`; `createOpenCookie` cannot see the wiring, so give it `privacyRestrictions` resolved for them), nothing is stored for the default, and a missing, unknown or unlisted region stays opt-in. A malformed profile throws a `TypeError` when the client is created. Google Consent Mode grants a signal whose mapped resources are allowed under either basis, after the read. `createConsentCookieReader` takes the same `regionProfile` at creation and the visitor's `region` per `read`. The server reader's first-visit result now types `prompt` as `boolean` where it was `true`, and it is `false` from a listed region, so TypeScript code that narrowed on it must handle both values. The auto product's runtime options accept `regionProfile`. `ConsentRuntimeTransitionEffect.record` is now optional, because the default's effect carries no record, so a `broadcast`, `reconcile` or `onTransition` that reads `effect.record` must check it. `AllowedResourceAccess.basis` has the new value `"opt-out-region"`.

### Patch Changes

- 184e9fc: A `DefinedPolicy` typed by one of core's entry points is now accepted where another entry point expects one. Passing the result of `definePolicy` from `@opencookie-dev/core` to an API typed by `/auto`, `/application`, `/reconciliation` or `/domain` no longer fails with TS2741 in a strict consumer, in ESM or CommonJS.
- f267fcd: When a decision expires, or the page adopts a narrower decision that another tab stored, and re-blocking a declared resource fails, as when a declared cookie cannot be deleted, the client now broadcasts the blocked state anyway. Before, Google Consent Mode's denied update and the `broadcast` callback were held back until the cleanup succeeded, so Google tags kept the granted signals while nothing was permitted. `refresh()` and `adoptStoredDecision()` still reject with the cleanup's failure, and when the broadcast then fails too, they reject with the cleanup's failure, not the broadcast's. After an expiry, a later `refresh()` retries only the steps that failed. As before, the client does not retry a narrowing it adopted from another tab.
- 8d521c5: The server consent cookie reader takes the browser's `privacyRestrictions` with each read, so both restrict the same purposes. Pass the set the browser is given as `privacyRestrictions` in the options of `read`. It only restricts, and a malformed set throws a `TypeError`. It cannot be combined with the reader's `globalPrivacyControl`. A reader with a `regionProfile` can take `privacyRestrictions` with each read instead of `globalPrivacyControl`, and it then ignores `Sec-GPC`.

## 0.2.5

### Patch Changes

- fff0a8c: Google Consent Mode can now ask Google to redact ad click identifiers while `ad_storage` is denied. Pass `adsDataRedaction: true` to `createGoogleConsentModeBroadcaster`, or on `googleConsentMode` for `bootstrapOpenCookie` and `bootstrapOpenCookieFromHead`, and `gtag("set", "ads_data_redaction", true)` follows the denied default. If that call fails, updates stay refused and the bootstrap stops. The option is off by default, so nothing new is sent unless you ask for it, and `command` then receives that call too: pass `gtag`, or a function that forwards every call to it.
- 127c39c: In the drop-in, a purpose kept while a new choice is stored is now announced revoked in `opencookie:change` when that choice cannot be confirmed or signalled, even if the storage its script declares cannot then be deleted, for example a cookie that script cannot reach. Before, the page never heard of that correction: the purpose stayed announced as permitted while nothing was permitted, so a bridge kept its vendor running.

  The client that `createAutoOpenCookieFactory` creates now passes each effect to its `reconcile` option once its own enforcement of the declared resources has settled, whether that enforcement succeeded or failed. It never passes an effect while that enforcement is still running, and a failed enforcement still fails the reconcile, so the decision reports it as before.

- b1b1c73: Add `@opencookie-dev/core/server` with `createConsentCookieReader`, so a server can read the decision a visitor's browser stored in its consent cookie from the request's Cookie header and leave out what the visitor has not permitted. The reader applies the browser's rules. It checks the installed policy file once, when you create it. It counts only one confirmed decision made under that policy, and a `Sec-GPC` header whose value, or any copy of it in a repeated header, is exactly `1` removes the purposes you name. A new choice the browser is still storing only removes purposes. Like the browser, it reads a stored state no earlier than its latest transition. It judges expiry on the server's clock, so while a visitor's clock runs ahead, a decision the browser has let expire stays active on the server for that long. A first visit, an unconfirmed choice, a duplicate, unreadable or other-policy cookie, and an expired or withdrawn decision all permit nothing, and `read` refuses a time that is not epoch milliseconds, such as one in seconds. The entry has no runtime dependencies and uses no Node.js API.

  The cookie store, which the drop-in uses with `data-oc-storage="cookie"`, now compares cookie names exactly, trimming only spaces and tabs, so a cookie whose name matches the key only after removing other whitespace, such as U+00A0, is no longer read as the decision.

## 0.2.4

### Patch Changes

- Other open tabs adopt a stored decision in place, and reload only when it blocks or revokes something that may already have run there.

  A record this tab cannot verify, or a decision already in flight, still reloads the tab.

## 0.2.3

### Patch Changes

- Categories and their purposes keep the order a policy lists them in.

  - `definePolicy` keeps the authored order of `presentationRootCategoryIds`, a
    category's `categoryIds` and its `purposeIds`, so the panel and the
    declaration show them in that order instead of alphabetically.
  - The order stays out of the policy's identity: both digests hash every
    identifier list sorted, so every existing policy keeps its digests and a
    reordering re-asks nobody.

## 0.2.2

### Patch Changes

- Policies in several languages, labelled categories, and containers that serve
  several purposes.

  - A purpose can carry `translations`, each with a canonical `locale`, `label`
    and `disclosure`. A category can carry a `label`, its heading, and
    `translations` of it. They are part of the policy's identity, so one policy
    serves every language and a decision stays current whichever one a page
    shows. A policy without them keeps its exact digests.
  - `resolvePolicyText(policy, locale)` returns the text to show in a page's
    language. `diffPolicies` counts a changed or added translation as
    visitor-facing text.
  - An optional resource with several purposes can declare
    `purposeMatch: "any"`. It is allowed when any one purpose is permitted, each
    judged on its own, while a restriction on the resource or its service still
    blocks it. The compact auto product keeps the all-of rule.
  - A declared exception can carry a `label`, shown in place of its id.
  - `projectGoogleConsentModePurposeState` grants each Consent Mode signal while
    the purposes mapped to it are permitted.

## 0.2.1

### Patch Changes

- The runtime projection's new `permittedPurposeIds` lists the optional purposes
  the visitor's decision permits now, by the same rule that blocks resources.
  Bridges to vendors OpenCookie does not load itself read it through the
  `opencookie:change` event.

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
