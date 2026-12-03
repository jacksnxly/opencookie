# @opencookie-dev/vanilla

## 0.6.0

### Minor Changes

- 655c09e: A declared script can now wait until the page has loaded or the visitor first interacts. Add `data-oc-start="load"`, `"interaction"` or `"load interaction"` to a blocked `<script>`: once its purpose is permitted, it starts when the window's `load` event has fired, at the visitor's first `pointerdown`, `keydown`, `touchstart` or `wheel`, or at whichever comes first, and at once when that has already happened, such as a press on Accept all. Consent gates it as before, and the purpose is announced and its storage kept at the grant; only the script waits. A start withdrawn before its trigger never happens and reloads nothing, and once the script has run, turning its purpose off reloads the tab as for any script. An empty value, an unknown or repeated word, a comma-separated list, or the attribute on an iframe is refused and reported like any malformed declaration, and the browser binding's `mount()` throws for it. The bootstrap, the drop-in and the browser binding all read it.
- dfae9a7: `bootstrapOpenCookie` and `bootstrapOpenCookieFromHead` take `regionProfile`, and the drop-in reads `data-oc-opt-out-regions` (regions separated by whitespace) and `data-oc-region` (the visitor's region from the site's server). While a listed region's opt-out default applies, the bar does not open, and the launcher or a page's own `data-oc-open-preferences` entry opens the settings, which show the named purposes on and offer Reject all. Saving the settings with no change stores nothing and the default stays; saving after a change stores the switches as shown. Any objection is an ordinary stored decision and wins. Without a listed region the banner behaves as before. The drop-in requires `data-oc-gpc-purpose-id` with `data-oc-opt-out-regions` and throws a `TypeError` without it. The bootstrap requires `globalPrivacyControl.purposeIds` to include every profile purpose, or `privacyRestrictions`, and throws a `TypeError` before anything mounts. The bootstrap's `broadcast` option can receive an effect without a `record`. A read through the browser binding before it mounts, a read while the browser blocks localStorage, and, with `data-oc-storage="cookie"`, a read while the browser ignores cookies (`navigator.cookieEnabled` is false) now report a failed read (`readiness: "invalid"` with a `read-failed` diagnostic) instead of an empty store, with the banner shown as before. An unchanged Save under the default closes the settings the way Close does.

### Patch Changes

- f267fcd: When a decision expires, or the page adopts a narrower decision that another tab stored, and re-blocking a declared resource fails, as when a declared cookie cannot be deleted, the client now broadcasts the blocked state anyway. Before, Google Consent Mode's denied update and the `broadcast` callback were held back until the cleanup succeeded, so Google tags kept the granted signals while nothing was permitted. `refresh()` and `adoptStoredDecision()` still reject with the cleanup's failure, and when the broadcast then fails too, they reject with the cleanup's failure, not the broadcast's. After an expiry, a later `refresh()` retries only the steps that failed. As before, the client does not retry a narrowing it adopted from another tab.
- d69a2ea: A page whose start rejects now applies a choice stored later on that page at once, or a decision a later read restores. The usual case is a decision store the site supplies whose `read()` rejects. What the decision does not permit is deleted, `opencookie:change` announces a change to the permitted purposes with `restored: false`, and a `data-oc-open-preferences` link opens the choices. A decision a late read restores is not sent to other tabs, and the next choice is compared against what it allowed. Until a later read succeeds, the page announces nothing. Before, none of this happened until the next page load. A built-in store reports a store it cannot read as invalid instead, and that is unchanged.
- be847e3: A browser binding whose client read its decision while no mount existed, as when an app calls `destroy()` in the same turn as `mount()` and mounts again later, now reads the stored decision on the next `mount()` before it shows anything. A stored choice the client can apply is restored instead of asked again, and a new choice made after it saves. The mount shows nothing until the client's own broadcast and reconcile ports have run for that choice; if one of them fails, the mount's `ready` rejects and nothing starts. For a stored state it cannot apply, such as a grant still waiting to be confirmed, the banner asks as before, and a choice made there is still not saved. Until a mount has read a choice it can apply, or found nothing stored, a destroy deletes no declared storage, unless the latest choice made on the page has been stored and read back.
- 40b31cf: The `destroy()` of what `bootstrapOpenCookie`, `bootstrapOpenCookieFromHead` or the browser binding's `mount()` returns no longer deletes the storage an allowed resource declares in `data-oc-stores`. It still removes the scripts and frames that runtime started and deletes what the visitor's current decision does not allow, including a store declared for a purpose that is not permitted. It deletes as before when it cannot read the current decision, except in a browser binding whose client has not read its decision through the binding (before that first read, or with a store that does not read through it, such as a cookie store), where it deletes nothing and reports the error. It also deletes as before while the page is still applying the decision it restored as it loaded, and, for the declarations still in the page once its pending work settles, when the stored decision changed since the page last applied one. A runtime destroyed after a newer mount started no longer removes the script the newer mount started, so in React's development StrictMode a granted vendor's script loads once; the first destroy at startup can still delete what the vendor stored on an earlier page load. `createBlockedScriptController()`'s `stop()` and `cleanup()` now remove only the scripts that controller inserted.
- Updated dependencies [184e9fc]
- Updated dependencies [f267fcd]
- Updated dependencies [dfae9a7]
- Updated dependencies [8d521c5]
  - @opencookie-dev/core@0.3.0

## 0.5.1

### Patch Changes

- 3da7c1d: Three gaps in what a cleanup never deletes are closed. A browser binding that is destroyed before its client has read the stored decision, as React's development StrictMode does, no longer deletes the key the client keeps its decision under. The stored refusal is kept, and the next page load restores it instead of asking again. `__Host-` and `__Secure-` match in any ASCII letter case, as browsers match them, so `__HOST-opencookie-consent` is kept and refused like the other spellings. The drop-in and the cleanup trim only spaces and tabs around a cookie, as core does, so a cookie whose name is padded with a no-break space is another cookie, not the decision.

## 0.5.0

### Minor Changes

- fff0a8c: Google Consent Mode can now ask Google to redact ad click identifiers while `ad_storage` is denied. Pass `adsDataRedaction: true` to `createGoogleConsentModeBroadcaster`, or on `googleConsentMode` for `bootstrapOpenCookie` and `bootstrapOpenCookieFromHead`, and `gtag("set", "ads_data_redaction", true)` follows the denied default. If that call fails, updates stay refused and the bootstrap stops. The option is off by default, so nothing new is sent unless you ask for it, and `command` then receives that call too: pass `gtag`, or a function that forwards every call to it.
- 7083db1: The banner can now speak every language a site writes copy for. `copy` on `bootstrapOpenCookie`, `bootstrapOpenCookieFromHead`, `mountOpenCookie` and the browser binding's `mount()` also takes a list of complete copies, and the banner shows the one for the page's `<html lang>`, read once when OpenCookie starts: the copy for that tag ignoring case, else for the tag without its last subtag down to its primary language, so `de-AT` shows `de`, else the first copy. The purpose texts from the policy's `translations` follow the copy shown. With such a policy, a decision made through `bootstrapOpenCookie` or `bootstrapOpenCookieFromHead` records the language of the copy shown; with `mountOpenCookie` or the binding, the client the site created records the locale the site gave it, if any. A list is refused before anything is shown when it is empty, a copy leaves out or blanks a text, a `lang` is not a language tag, or two copies share a language. One copy works as before, with English for what it leaves out. The English copy is now exported as `VANILLA_COPY_EN`.
- adbeaaf: `purposeStores` declares the cookies and Web Storage entries a vendor writes when the site starts it from its own code, keyed by purpose, such as `purposeStores: { analytics: ["cookie:ph_*_posthog", "local:ph_*_posthog"] }`. `bootstrapOpenCookie()`, `bootstrapOpenCookieFromHead()`, `mountOpenCookie()` and the browser binding's `mount()` take it. Whenever a purpose is not permitted, on a page load or when the visitor turns it off, OpenCookie deletes its stores where script can reach them, before `opencookie:change` reports the change, and an unknown purpose, an empty list or a malformed token is refused before anything mounts. A name that could match OpenCookie's own stored decision, one that starts with `opencookie` or matches the bootstrap's `storageKey`, is refused too. `purposeStores` must be an object keyed by purpose, and the browser binding never deletes a Web Storage key its client stores the decision under, even when a declared pattern matches it. A store name in `purposeStores` or `data-oc-stores` may now contain `*` anywhere after its first character, and each `*` matches any run of characters.

### Patch Changes

- abb61ba: `opencookie:change` no longer reports a purpose the visitor keeps as revoked while a new choice is stored, so a bridge does not stop and restart that vendor. A purpose the new choice drops, or whose dependency it drops, is still announced at once, and one it adds is announced once the choice is stored. If the choice is written but cannot be confirmed or signalled, a kept purpose is announced revoked then, and a newer choice made before the first one is stored can also announce it revoked, then permitted again. With `mountOpenCookie` and a client you create, purposes are announced as before.
- fc447e4: The banner shows the links it checked when it mounted. Changing the `links` list or its entries afterwards no longer changes them.
- 08b0819: A bootstrap given a `storageKey` with spaces around it now notices other tabs' decisions, a withdrawal included. It stored its decision under the trimmed key but read other tabs' under the key as given.
- db0113e: Declared storage can no longer delete OpenCookie's own decision under a name OpenCookie knows. `purposeStores` and `data-oc-stores` refuse a name or pattern that could match one starting with `opencookie`, including the `__Host-` and `__Secure-` cookie names, and every cleanup keeps those names, the bootstrap's `storageKey`, the drop-in's `data-oc-storage-key` and the browser binding's Web Storage keys, whatever pattern matches them. OpenCookie cannot see where a `store` passed to the bootstrap or a client passed to `mountOpenCookie()` keeps the decision, nor a decision cookie under another name, so never declare those. Broad vendor patterns such as `cookie:_*` keep working.
- 127c39c: In the drop-in, a purpose kept while a new choice is stored is now announced revoked in `opencookie:change` when that choice cannot be confirmed or signalled, even if the storage its script declares cannot then be deleted, for example a cookie that script cannot reach. Before, the page never heard of that correction: the purpose stayed announced as permitted while nothing was permitted, so a bridge kept its vendor running.

  The client that `createAutoOpenCookieFactory` creates now passes each effect to its `reconcile` option once its own enforcement of the declared resources has settled, whether that enforcement succeeded or failed. It never passes an effect while that enforcement is still running, and a failed enforcement still fails the reconcile, so the decision reports it as before.

- b1b1c73: Add `@opencookie-dev/core/server` with `createConsentCookieReader`, so a server can read the decision a visitor's browser stored in its consent cookie from the request's Cookie header and leave out what the visitor has not permitted. The reader applies the browser's rules. It checks the installed policy file once, when you create it. It counts only one confirmed decision made under that policy, and a `Sec-GPC` header whose value, or any copy of it in a repeated header, is exactly `1` removes the purposes you name. A new choice the browser is still storing only removes purposes. Like the browser, it reads a stored state no earlier than its latest transition. It judges expiry on the server's clock, so while a visitor's clock runs ahead, a decision the browser has let expire stays active on the server for that long. A first visit, an unconfirmed choice, a duplicate, unreadable or other-policy cookie, and an expired or withdrawn decision all permit nothing, and `read` refuses a time that is not epoch milliseconds, such as one in seconds. The entry has no runtime dependencies and uses no Node.js API.

  The cookie store, which the drop-in uses with `data-oc-storage="cookie"`, now compares cookie names exactly, trimming only spaces and tabs, so a cookie whose name matches the key only after removing other whitespace, such as U+00A0, is no longer read as the decision.

- 0522b13: While a decision is being applied, `purposeStores` keeps a purpose's storage as long as the stored decision grants the purpose and every purpose it requires: a decision the page restores as it loads, or a choice made on the page once its write was read back. When such a choice cannot be confirmed or signalled, `opencookie:change` reports the purpose revoked, but its storage stays, because the stored choice still grants it and the next page load applies it. The storage of a purpose that a privacy signal restricts is never kept. When a choice made on the page leaves a purpose without one it requires, or the browser loses the choice's write so that nothing is permitted, the purpose's storage is deleted before `opencookie:change` reports it revoked. It is deleted too when another tab changed the stored decision first, so that the choice is not written: the tab cannot tell what the other tab stored, and the vendor starts over with a new identifier.
- Updated dependencies [fff0a8c]
- Updated dependencies [127c39c]
- Updated dependencies [b1b1c73]
  - @opencookie-dev/core@0.2.5

## 0.4.0

### Minor Changes

- A tab that hears a decision before the stored write reaches it keeps adopting for up to two seconds. On the drop-in, `bootstrapOpenCookie()` and the framework bindings, a tab that reads a record it cannot take, such as one from another policy version, reloads at once. A tab mounted by `mountOpenCookie()` with its own client reloads when the two seconds end if it still holds a record it cannot take: a choice of its own that failed to store, or a record from another policy version; a choice of its own that is stored within the two seconds ends the wait without a reload. A store that stays unchanged, as another install's announcement leaves it, never reloads the tab.

- The banner root is appended after the page's content, so a skip link stays the first keyboard stop.

  The banner is a labelled region with tabindex -1, and it is still not modal.

  The banner itself has no focus outline; its controls keep their focus rings.

  On a first visit, when nothing is stored and the page has not focused anything, focus moves to the banner.

- Other open tabs adopt a stored decision in place, and reload only when it blocks or revokes something that may already have run there.

  A record this tab cannot verify still reloads it; the entry above gives the timing.

- Accept Next.js 15 as a peer of `@opencookie-dev/next`; every `pnpm verify` runs a fresh Next.js 15.5.9 App Router app beside both routers on 16.3.2.

  When `opencookie init` cannot install its packages, the error names every file init still has to create, including the record, and says to run init again.

  A generated starter policy or resource policy names each issue's code and path when it is invalid.

  The browser binding's mount accepts banner links and the launcher option, and refuses a link that could run script before anything mounts.

  The banner's choices come before its links in the DOM.

  The save-failure notice is drawn as a card.

  `googleConsentMode.command` is required, the default tokens live on `:where(.oc-root)`, and a presented category without a label shows its id.

  The soft and minimal templates give the banner links their own row below the choices under 52.5rem.

### Patch Changes

- Updated dependencies [e087b88]
  - @opencookie-dev/core@0.2.4

## 0.3.0

### Minor Changes

- A new default look, a stylesheet that yields to the site, and four options on the programmatic bootstrap.

  - The default banner is a quiet card: rounded, softly shadowed, in the page's
    own type, with the text across the width, the site's legal links at the
    bottom left and three equally wide choices at the bottom right. Reject and
    accept are identical at every width; settings is the outlined choice and
    gains the class `oc-btn--quiet`. The settings panel draws its checkboxes as
    switches. **An upgrade changes how the default banner looks.** A site that
    restyles it under `.oc-root` keeps its own design.
  - The stylesheet is now the first element of `<head>` and its root rule has no
    specificity, so a plain site rule of equal weight wins. New tokens:
    `--oc-radius`, `--oc-border` and `--oc-shadow`.
  - `links` shows the site's legal links in the banner. An address must be
    `http`, `https`, a path on the site or a fragment.
  - `globalPrivacyControl: { purposeIds }` reads the browser's Global Privacy
    Control signal and restricts those purposes. An id the policy does not have
    is refused before anything mounts.
  - `receipt` hands each consent receipt to the site.
  - `VANILLA_COPY_DE_DU` is the informal German copy.
  - Under `launcher: false` the launcher returns when the page's own settings
    link goes away without a reload.
  - A category whose only purpose has the same label is shown once.
  - The `soft` and `minimal` templates size the choices by the grid, so reject
    and accept no longer differ in width with longer labels.

## 0.2.5

### Patch Changes

- The banner belongs to the page, and a template kit to start a design from.

  - The dark palette follows the page's own `color-scheme` instead of the
    visitor's OS, so a light-only page keeps a light banner. A page that declares
    `color-scheme: light dark` or `dark` gets the dark palette.
  - The bar's close control is plain text again, and the settings title no
    longer draws a focus ring after a mouse click.
  - Two templates, `soft` and `minimal`, ship as CSS files under
    `@opencookie-dev/vanilla/templates/*`. They only restyle, scoped to
    `.oc-root`, and your own rules still win. The class names a site may style
    are documented and kept stable.
  - Deleting a declared cookie no longer writes domains a browser refuses, such
    as a top-level label or part of an IP address, which Firefox logged as a
    console error on every withdrawal.

## 0.2.4

### Patch Changes

- A page with its own settings link can leave out the floating launcher.

  - `launcher: false` on `bootstrapOpenCookie()`, `bootstrapOpenCookieFromHead()`
    and `mountOpenCookie()` omits the launcher while the page carries a
    `data-oc-open-preferences` element, and a decision in the banner moves focus
    to that element. A page without one keeps the launcher.
  - Categories and their purposes are shown in the policy's order.

- Updated dependencies
  - @opencookie-dev/core@0.2.3

## 0.2.3

### Patch Changes

- The programmatic route for a real site: `<head>`, several languages, a tag
  manager's container, and exceptions.

  - `bootstrapOpenCookieFromHead()` sends the denied Consent Mode default in the
    calling task, before a tag manager's inline snippet, and mounts once the
    document is parsed. The drop-in sends its default from `<head>` too; define
    `gtag` before its tag.
  - The panel shows a policy's translations in the copy's language and each
    category's label, and records the language the visitor decided in.
  - `declaredExceptions` lists what runs whatever the visitor chooses, with an
    optional `label`, under "Not controlled by these choices".
  - `data-oc-category="analytics advertising" data-oc-match="any"` loads a
    container when any one of its purposes is permitted. `googleConsentMode`
    takes `purposeMapping` in place of `mapping`. Turning off one of a started
    container's purposes reloads the tab, and a `purpose=` prefix in
    `data-oc-stores` deletes that purpose's storage while the container stays
    allowed.
  - `installedPolicy` takes the JSON `opencookie policy install --out <file>.json`
    writes, and refuses to mount when its digests do not match.

- Updated dependencies
  - @opencookie-dev/core@0.2.2

## 0.2.2

### Patch Changes

- Withdrawal in the visitor's own tab, and three ways for a site to work with
  the banner.

  - Once a decision made in this tab is stored and turns off a script the page
    ran, the tab reloads, because a script that ran cannot be unloaded. A
    hand-wired `mountOpenCookie` reloads when its stored decision blocks a
    resource the last one allowed. A first Reject all, a grant and a revoked
    frame do not reload.
  - A blocked script or frame can declare what it stores with
    `data-oc-stores="cookie:_ga local:ph_*"`. Whenever the resource is blocked,
    OpenCookie deletes those cookies and Web Storage entries where script can
    reach them.
  - Any element with `data-oc-open-preferences`, such as a footer "Cookie
    settings" link, opens the choices on every entry point, including the
    drop-in.
  - Every entry point dispatches `opencookie:change` on `document` with the
    permitted and revoked purposes, so a bridge can stop a vendor it started,
    for example PostHog.

- Updated dependencies
  - @opencookie-dev/core@0.2.1

## 0.2.1

### Patch Changes

- Fixes from an independent review of 0.2.0.

  - A tab no longer reloads itself later after the visitor's own denial or
    withdrawal.
  - Two installations on one origin no longer reload each other's tabs. A tab
    reloads only when its own stored decision changed.
  - A page re-checks its stored decision on `pageshow` only when it is restored
    from the back-forward cache, not after every load. Before, a stored
    decision that changed in the first half second after a load reloaded the
    page.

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
