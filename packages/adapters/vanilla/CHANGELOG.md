# @opencookie-dev/vanilla

## 0.8.0

### Minor Changes

- 4f65323: The new `panel` template puts the first choices in a floating panel and opens settings in the centre of the page. It uses your site's type and follows its light or dark colour scheme. The `soft` and `minimal` stylesheets are byte for byte the same as in 0.7.3.

  To switch, replace your template import with `import "@opencookie-dev/vanilla/templates/panel.css";` after OpenCookie.

### Patch Changes

- 8bf3929: On HTTPS, when a visitor's browser storage is full, OpenCookie may save a full refusal or withdrawal in a cookie named `__Host-opencookie-refusal.<encoded storage key>`, by default `__Host-opencookie-refusal.opencookie.consent`. On a port other than 443, the port follows `refusal`. Include it in your cookie list if you use the default browser storage. The cookie can last up to 400 days, even after a later choice. Local storage takes priority while it holds a choice. If that choice disappears, the refusal applies again. Failed acceptances and partial choices follow the existing save-failure rules.

  The notice after a failed save now says that the next page may not know the choice, in English and both German texts. It is plain text with a small sign instead of a coloured block, and its button says "Try saving again" after a refusal too.

- 43a11af: Production builds with webpack now keep imported OpenCookie template stylesheets.
- f0926af: The banner's Retry button, and `retryPendingGrant()`, now try once more when they are used while the failing save is still ending. Before, such a press only shared the result of the failed save, so the visitor had to press again. Each press tries at most once more, and nothing is permitted before the choice is stored and read back. A failed `broadcast` is not tried again this way: a repeated choice now reports it, as Retry does, and the next press calls `broadcast` again.
- Updated dependencies [f0926af]
  - @opencookie-dev/core@0.4.4

## 0.7.3

0.7.2 was not published to npm. This version carries its changes too.

### Patch Changes

- 90fd99c: `bootstrapOpenCookie()` and `bootstrapOpenCookieFromHead()` now send the denied Google Consent Mode default before they check anything else. Before, a start that was refused, for example because of a blank policy version or an invalid mapping, could end with an error and no default, and Google applies no restriction to a signal nobody has set.
- 6d32076: `createGoogleConsentModeBroadcaster`, and with it the `googleConsentMode` option of the vanilla bootstrap, now refuses a `mode` other than `basic` or `advanced` with a TypeError, after sending the all-denied default. Before, a mistyped mode was kept without a word. The drop-in script already refused one.
- daf7107: In a region the site lists as opt-out, a visitor who makes several choices in a row no longer loses what they turned off when the later choices cannot be saved. Before, a wider choice that failed could clear the stored one although a newer choice, already waiting, turned the same purpose off again. When that one failed too, the next page permitted the purpose by default.
- 65c0570: A tab that keeps a purpose after another tab's choice was stored first now notices when the stored decision is removed, also after an earlier decision ran out in that tab. Before, it could keep that purpose running with nothing stored until the page was loaded again.
- 65e2cce: When the stored decision is removed at the moment a page announces the visitor's own choice, the page now notices and reloads. Before, it took the empty store as what it already knew and could keep optional purposes running with nothing stored until the page was loaded again. This applies to the drop-in script, to `bootstrapOpenCookie` with any store, and to the framework packages when the decision is in the storage they provide.
- 94b6868: In a region you list as opt-out, a refusal that cannot be saved, for example because the browser's storage is full, no longer brings back a purpose the visitor had already turned off. Before, it could clear the older choice, and the next page then permitted the region's default: a visitor who had saved only "comfort" got analytics again. The older choice now stays. It is cleared when it denies nothing of that default, or when it allows more than the default does under Global Privacy Control and the default brings back nothing it denied. A purpose it allowed then stays allowed on the next page, until a refusal can be saved. The same goes for a choice that was still being saved when the visitor refused: the next page finishes saving it and sends its receipt.
- aa38c41: In a region you list as opt-out, a choice that cannot be saved, for example because the browser's storage is full, no longer brings back a purpose that both it and the choice before it had turned off. Before, the older choice could be cleared, and the next page then permitted the region's default: a visitor who had saved only "comfort" and then only "marketing" got analytics. The older choice now stays, and what it allowed stays allowed on the next page, until a choice can be saved. A new choice that was stored although the store reported a failure is no longer cleared either when it turned off a purpose of that default: the next page applies it. The one-line drop-in has a single purpose and was not affected.
- eed2ff3: A refusal that cannot be saved no longer leaves an earlier acceptance behind when that acceptance is still being written. With a store of your own that answers slowly, its write could land after the refusal had cleared the store, and the next page then permitted what the visitor had refused. Such a write is now cleared as soon as it ends, and the refusal does not wait for it. The built-in browser storage writes at once and was not affected by this.

  In a region you list as opt-out, a late choice that denies one of the purposes that are on by default there stays, as before: clearing it would permit that purpose on the next page.

- With a slow consent store, frames could keep running and Google Consent Mode could keep reporting permission until a withdrawal was saved. OpenCookie now removes the affected frames and sends the denial as soon as the visitor withdraws permission. After an acceptance that could not be saved, a refusal can still wait for the store first. New permissions still take effect after the choice is stored and verified.
- 0743e69: A site's own `broadcast` or `reconcile` callback that refuses while it applies a choice no longer leaves the page without an answer. When the stored choice had changed in the meantime, because another tab saved one or because the page was cleaning up after a failed save, the choice and the refusal waited for each other. Neither was answered, and a later "Accept all" on that page had no effect until a reload. The refusal is now saved over what the store holds.
- 55f0f06: A stored refusal now stays stored on a page outside the regions a site lists as opt-out when a newer refusal cannot be saved there, for example because the browser's storage is full and the policy has changed since. Before, the failed save cleared it, and a later page in a listed region permitted that region's default again. When there was nothing to clear, the result of such a failed refusal no longer names `denial-clear-failed`.
- 93ce9f9: Save a choice that a visitor makes again while its first save is failing. The second click joined the first one and shared its result, so neither was saved. In a region where a site lists a purpose as opt-out, the next page then ran it again although the visitor had turned it off twice. The second click now tries once more when the first one ends unsaved.
- 8bfce3f: A withdrawal that repeats an earlier one now sends its receipt when it is stored as a new decision, because another tab had stored a different choice in between. Before, the decision was saved but the receipt callback did not hear of it.
- c154aab: A choice that was saved and took effect now sends its receipt also when the visitor replaces it before its last steps have run, for example with a second choice right after the first. Until now the receipt callback never heard of the first one. The newer choice does not wait for that receipt, so a receipt callback that fails there is not reported in the first choice's answer. In every other case the receipts are the same as before.
- 768f1b3: The notice after a failed save no longer says that previously saved choices remain in effect. Most failed saves also remove the earlier choice, so the notice now says that the site may ask again on the next visit. A site that passes its own `persistenceFailure` text should check it for the same claim.
- 811a4c1: An acceptance no longer stays stored when the visitor refuses twice in a row while a slow store of your own is still answering. This needed an earlier refusal that could not be saved. The acceptance was then stored after the first new refusal, the second one did not know of it, and the next page permitted what the visitor had refused. The built-in browser storage answers at once and was not affected by this.
- 71f0689: An acceptance that a store of your own had saved but could not read back no longer stays stored when the visitor refuses twice in a row. As in the case with a slow store, this needed an earlier refusal that could not be saved: the page took the acceptance for not stored, the second refusal did not look for it, and the next page permitted what the visitor had refused. The built-in browser storage answers at once and was not affected by this.
- Updated dependencies [6d32076]
- Updated dependencies [daf7107]
- Updated dependencies [65c0570]
- Updated dependencies [94b6868]
- Updated dependencies [aa38c41]
- Updated dependencies [eed2ff3]
- Updated dependencies [0743e69]
- Updated dependencies [55f0f06]
- Updated dependencies [24dffea]
- Updated dependencies [93ce9f9]
- Updated dependencies [8bfce3f]
- Updated dependencies [c154aab]
- Updated dependencies [811a4c1]
- Updated dependencies [71f0689]
  - @opencookie-dev/core@0.4.3

## 0.7.2

0.7.1 was not published to npm. This version carries its changes too.

### Patch Changes

- A tab now stops what a "yes" started when a "no" in another open tab crossed it. Both choices can be stored as the same revision of one record, and the tab then took the "no" for the decision it already had: it did not reload, so a script it had started ran on until the next page load, and a banner mounted on your own client did not take the "no" over at all.
- 3695059: `reconcile` no longer hears an acceptance before it counts. When a callback was still busy with a refusal and the visitor accepted again, the end of that callback passed the new acceptance to `reconcile` at once, although it was still being saved. A tracker could start early, also for an acceptance that then failed to save. `reconcile` now hears it only from the acceptance's own steps, once the stored choice has been read back. Until then a `reconcile` that ends late hears what still counts, usually nothing. An acceptance that failed or was replaced while a repeated `broadcast` was still running no longer reaches `reconcile` either.
- a7e8373: A `broadcast` or `reconcile` that fails on a refusal is called again. The refusal was saved and reported as `degraded`, but the callback never heard it again before the next page load, so a tracker that only this callback stops could keep running. The next `refresh()` now repeats the refusal to the callback that failed, and rejects if it fails again. A second refusal repeats it as well and waits for the callback, unless a repeat is already under way. It saves nothing, sends no second receipt and still answers `unchanged`. Neither waits for an acceptance that is still being applied. An acceptance made during the repeat starts once the callback has answered.
- 5f55281: The last choice counts, also when it is a refusal that has nothing to change. A "Reject all", an empty save or a withdrawal made right after an acceptance could end as `unchanged` while that acceptance was still waiting, for example for the page start or for an earlier refusal, and the acceptance was then saved and applied. Such a refusal now ends every acceptance made before it, and that acceptance answers `invalidated`. An acceptance withdrawn before anything was stored is not saved, so the visitor is asked again.
- c07462b: In a region where purposes run until the visitor objects, a Save in the settings that matches what already runs now counts while an earlier choice is still being saved. Before, the page ignored it and kept the earlier choice.
- 6c51071: A refusal made after a failed first read is no longer lost to a reload. A page whose client starts from an `initialRecord` reloaded when its later read settled to less, also while the visitor's refusal was still being written or could not be saved, so with a slow store the next load could permit the old purposes again. Such a page now reloads once, after the refusal is stored.

  On any page whose first read failed, a refusal is also the only change it reports. When a later read had found the older choice and its `reconcile` had not answered yet, a refusal and opening the settings in the same turn sent `opencookie:change` with the old purposes first. While such a refusal is being applied, the client's snapshot reports `grantActivation: "pending"` without a `pendingGrant`, as it already did for a choice made during the start.

- c07462b: A page now stops permitting a purpose as soon as the visitor saves a choice that turns it off while keeping others. Before, with a store that takes time to answer, the page kept permitting it until the choice was stored. Rejecting everything already did this. A second change made while the first is still being saved waits for it. The `opencookie:change` event names the purpose at once, and what its vendor stored is deleted then. The `broadcast` and `reconcile` callbacks still hear a new choice after it is stored, and a script or frame that already runs ends then too.
- dc4cb34: A visitor who turns a purpose off while another tab is loading keeps that choice. The loading tab stages or writes back the older choice for a moment, and the new one then ended as not saved, so the next page load permitted the purpose again. The choice is now saved over that older copy, also when the copy lands while the choice's own `broadcast` runs. This covers choices that only keep purposes the older one granted; one that adds a purpose still ends as not saved when another tab changed the store meanwhile.
- In a region a site lists as opt-out, an objection already stored now stays stored when a later refusal cannot be saved, for example because the browser's storage is full. Before, the failed save cleared it, and the next page load permitted the region's default again. That includes a choice that allows only some of the purposes the region's default allows. A refusal or withdrawal repeated after, or while, the first one fails is now stored as well; before, it could be answered as `unchanged` with nothing stored.

  In every region, a refusal whose write the store loses once is now written again instead of ending as `degraded`. A refusal that is found stored no longer looks failed, so the drop-in's notice that the choice could not be saved goes away, and a withdrawal repeated after a failed one sends its confirmed receipt. A refusal repeated while an older acceptance is back in the store is stored again, and an acceptance made right after two refusals is no longer lost to the second one.

- With a store that answers slowly, quick choices in a row now count as the last one in many more orders, also on the next page load. Before, a refusal or withdrawal made while an acceptance was still being written could be undone by a reload, a choice that repeated an earlier one could lose to the one in between, and an acceptance right after a refusal could end unsaved. The built-in stores answer at once and were not affected.
- fbd4b12: A refusal that a newer choice overtakes before anything is stored now ends as `invalidated`. Before, it failed with an internal error, although the newer choice was applied correctly.
- 49cb1c5: A save that turns off only some of the purposes this page had stored as granted is now kept at once when another tab saved a newer choice and your `broadcast` never answers during the page load. Before, it waited for `broadcast`, so the refused purposes came back on the next page load. A Reject all your `broadcast` makes itself in that situation is now stored too; before, it was dropped as `invalidated`.
- cf9c7b0: A refusal made while your own `broadcast` or `reconcile` still applies an acceptance now has the last word there. If such a callback loads a script first, it finished the acceptance after it had heard the refusal, so a tracker could keep running although the refusal was saved. The callback now hears the refusal again once it has finished, or failed, the acceptance. It can therefore hear the same refusal more than once. The promise of that `acceptAll()` or `savePreferences()` resolves after the second call. A callback that awaits `refresh()` while an acceptance is still being applied no longer waits for the retry of a callback that failed, because that retry only runs after the acceptance.
- With a store that answers slowly, a refusal or withdrawal made while an acceptance was being stored could be followed by a moment in which `getSnapshot()` still permitted the accepted purposes, until the refusal itself was stored. That acceptance now permits nothing once the refusal waits for it. A refusal made while an earlier refusal is still being stored can still be followed by such a moment. The built-in stores answer at once and were not affected.
- 7588e0d: A refusal made right after several quick choices, or while another tab saves a choice, no longer starts over without end. Before, the page could stop responding and the refusal was not saved.
- 528e0ae: A refusal is now saved over a choice from another tab that this tab has not heard of yet. Until now such a "Reject all", withdrawal or empty save was not saved, and the page then took the other tab's choice over and allowed the refused purposes again. The refusal is stored as the next revision of that choice, and its receipt names that revision. A refusal that cannot read what is stored is still shown as not saved.

  This also holds when the tab already shows a refusal, or no choice yet, while another tab has stored or is saving an acceptance. A choice that keeps something on is still never written over a decision the tab has not seen.

- 8f84ae9: A refusal, or a choice that turns something off, is no longer lost when another tab that is loading writes the older choice back while this tab still runs its `broadcast`, `reconcile` or `receipt`. The tab puts its own choice back instead of reloading into the older one. A refusal made while the first acceptance was still being saved is put back too. A choice the visitor made later in the other tab still wins.
- cd86d39: A saved refusal no longer gets lost when another tab is loading at the same moment. That tab can still read the old choice and write it back over the refusal; the page that saved the refusal then took the old choice over and allowed the refused purposes again. Now that page puts its refusal back, as often as the old choice lands on it. This needs that page to stay open and to listen for other tabs, as `bootstrapOpenCookie` and the drop-in do.
- b1b76f1: Code that makes several choices at once can no longer freeze the page. An acceptance replaced in the same turn, followed by two more refusals in one turn while your `broadcast` or `reconcile` still ran, waited for ever on a refusal that had already ended. A visitor's own clicks could not cause this.
- 658b0e6: An open tab no longer reloads while another tab is still saving a choice. A choice is stored in two steps, and the second waits for your `broadcast`. A tab that read the store in between could not take the choice over and reloaded, most often when `broadcast` took longer than half a second. It now keeps what it has, looks again every half second, and takes the choice over once it is stored.

  `adoptStoredDecision()` answers `"unchanged"` in that case, where it answered `"unavailable"`. It still answers `"unavailable"`, and the page still reloads, when this tab permits something the choice being saved does not permit here, for example because it was made under a policy version this tab does not know, when this tab's own decision has ended by then, or when the choice follows a decision this tab has not read yet.

- 9cd9aaf: The packages are built with a newer bundler, which makes the browser files slightly smaller. Policy digests do not change, so no visitor is asked again.
- Updated dependencies [3695059]
- Updated dependencies [a7e8373]
- Updated dependencies [5f55281]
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
  - @opencookie-dev/core@0.4.2

## 0.7.1

### Patch Changes

- 94532cc: An acceptance made while a refusal is still blocking another tab's grant now reaches `reconcile`, and `pendingGrant` clears. Before, the page reported the acceptance as confirmed, but a site that starts its services from `reconcile` left them off until the next choice or page load.
- 76a8d9a: A refusal is stored even when your `broadcast` or `reconcile` never answers. On a page that announces a stored acceptance to your ports, a Reject, Save or Withdraw waited for those ports. If one never answered, the choice was not saved, and the next page load applied the old acceptance again. A refusal now ends that wait, so it is stored, other open tabs hear it, and what the refused services stored is deleted.
- b1216bd: In a region a region profile lists as opt-out, an objection that leaves every purpose off (Reject all, a save with every purpose off, or a withdrawal while the default applies) now lasts 366 days, or the consent duration when that is longer, before the visitor is asked again with nothing running. The drop-in's decision cookie lives 400 days there, or the consent duration when that is longer, so an objection that has ended is read and asked about instead of reading as a first visit, where the default runs. A choice that leaves a purpose on, and an objection outside a listed region, keep the consent duration. A Reject all in a listed region also renews a shorter refusal that is still active, such as one stored by an earlier version, so it lasts 366 days from then.
- 11cea10: A refusal made while the page announces a stored acceptance is now the first thing `opencookie:change` reports on a site that creates its own client and calls `mountOpenCookie`. Before, while `reconcile` had not answered, the page dispatched the old purposes after the visitor refused, and the refusal right after, so a listener could start a vendor in between. On every entry point, Reject all, a save with every purpose off and a withdrawal are also stored when another tab saved a newer choice and your `broadcast` never answers; a save that keeps some purposes still waits in that case. The consent bar also comes back when a visitor saves unchanged settings while the announcement still runs.
- 681e016: The consent bar no longer flashes for a returning visitor when your `broadcast` is asynchronous. While the page announces the confirmed choice it loaded, it draws nothing for up to half a second. If the announcement takes longer or fails, the bar shows as before, and opening the settings ends the wait at once.
- ae9d34f: Your own `data-oc-open-preferences` link now opens the choices while the page is still announcing a returning visitor's stored choice. Until now the click was ignored until your `broadcast` had finished, so the link never worked on a page where it did not finish.
- Updated dependencies [94532cc]
- Updated dependencies [76a8d9a]
- Updated dependencies [b1216bd]
- Updated dependencies [11cea10]
  - @opencookie-dev/core@0.4.1

## 0.7.0

### Minor Changes

- 5f2f503: A site can now ask for Consent Mode ads data redaction from the drop-in, with `data-oc-google-ads-data-redaction="true"`, or by passing `adsDataRedaction: true` on core auto's Google input. Google then receives `gtag("set", "ads_data_redaction", true)` right after the denied default. The call stays off unless the site asks for it, and if it fails the defaults are not established. If the rest of the Google setup is valid, any value other than `"true"`, `"false"` or a blank one stops the drop-in after it sends the denied default.
- 878be7b: When the drop-in has a Google Consent Mode mode (`data-oc-google-consent-mode`) and the page has no `gtag` function, it now defines Google's standard one (`window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);}`), queues the all-denied default through it and starts, where it used to refuse and send nothing. A Google tag or Tag Manager container loaded afterwards that reads `window.dataLayer` finds the default first, and a site's own snippet that keeps `window.dataLayer = window.dataLayer || []` keeps the same queue. A site that renames its data layer defines its own `gtag` for it before the drop-in, as before. A refusal with a mode set sends the default through the stub too. Without a mode the drop-in defines nothing, and a page's own `gtag` is used as before.
- 7399173: A withdrawal or a save made on a page whose start could not read the stored decision is now saved. Each reads the store first. A withdrawal withdraws the choice the next page load would apply, a choice another page left half-saved included; when that choice records no grant, a refusal or no choice at all, it stores nothing. A save stores what the visitor turned off over that choice and keeps off each purpose the choice refused, because the visitor chose without seeing it; with no choice stored, or only one past its expiry, the save is stored as chosen. Before, the withdrawal changed nothing and the save was not stored, so the next page load applied the earlier choice, an Accept all included. Accept all on such a page still never overwrites a stored decision it could not read.

  After such a save, the banner names the purposes it kept off in an alert, with Settings to turn them on and Close to leave them off. Its text is the new optional copy text `keptOff`, in English and in both German copies. A site's own copy without it shows the English text, so copies written before it still load. `VANILLA_COPY_EN`, `VANILLA_COPY_DE` and `VANILLA_COPY_DE_DU` are now typed `Required<VanillaOpenCookieCopy>`.

### Patch Changes

- 87e4e48: `createGoogleConsentModeBroadcaster` now sends the all-denied Consent Mode default through its `command` before it refuses its options: an `adsDataRedaction` that is not a boolean, or a `waitForUpdateMs` that is not a positive integer or is set in basic mode, the default. It then throws the same error as before. Only the default goes out, never the wait time or the ads data redaction setting, and only through a `command` function the options hold as their own plain property: one that is inherited, as a class method is, or defined by a getter gets nothing, as does a `command` that is not a function. Vanilla's `bootstrapOpenCookie` and `bootstrapOpenCookieFromHead` pass these refusals on, so their `googleConsentMode` option now sends the default first too. Core auto's `establishAutoGoogleConsentDefaults` and `create` still send exactly one default for such a refusal, and nothing through a command `establishAutoGoogleConsentDefaults` returned.
- ef248cf: A choice made in a tab after another tab changed the stored decision used to leave that tab permitting nothing. When another tab's write changes the stored decision before a choice made in this tab is written, the tab reads the stored decision again. It keeps permitting what its last decision, the stored decision and the choice all grant, and while another tab's choice is still being saved, only what that choice grants too. It starts nothing new before its own write is read back, and stops what the stored decision refuses, so `purposeStores` keeps a vendor's storage while the stored decision still grants the purpose. A different choice made next in that tab still deletes that storage once before it is applied. If the stored decision is removed later, `adoptStoredDecision()` counts that as a change for a tab that kept a purpose this way, so the browser runtime reloads the page rather than keep running it with nothing stored. When it cannot read the stored decision, or finds none, it keeps nothing, as before. A retry of the choice that finds another tab's write, or a stored value that is not a valid decision, follows the same rule. A retry whose read of the store fails keeps what the tab permits, and one that finds no stored decision writes the choice.
- a324868: A stored decision the browser runtime reads as expired is now removed from the store when it refuses no purpose, just after the expiry steps when a page is open and otherwise when the next page runs, so a server that reads the same cookie stops permitting at that point and the next load starts as a first visit. The page keeps showing the expiry and asks again. A decision that refuses any purpose stays stored, on every page, so a later page in a region the site's region profile lists as opt-out still reads the refusal and asks again. A page in such a region keeps any expired decision. Each page judges the region for itself, so a page that does not resolve a listed region removes a decision that refuses nothing, and the next page in the listed region then runs the region's default, as on a first visit. A withdrawal or a choice still being saved is never removed.

  `adoptStoredDecision()` now answers `"unchanged"` for an empty store when the tab holds no stored decision, or only one it read as expired, where it answered `"unavailable"`.

- 0795bd4: When the browser refused to save a decision the page restored as it loaded, and a later choice failed to save as well, an Accept all (or the same choice) that also failed permitted everything the stored decision had granted, with nothing stored. The same thing happened on a page whose decision had loaded normally, after a narrower choice failed to save: Accept all, or the same choice, also failed and put those purposes back with nothing stored. Any choice that failed to save while a Reject all was still reading the stored decision did the same with the purposes it shared with that decision. A choice that fails to save now permits only what the page already permitted, until it is stored and read back, and the next successful save permits it. When the page permits less than the stored decision, for example after a choice that failed to save or while another choice is still being saved, choosing the stored decision again is now saved again and reported committed, not unchanged.
- ec1996d: A client the site builds with an `initialRecord` now reloads the page when its first read settles to less than the record permitted. Mounted with `mountOpenCookie()`, it reloads if the read blocks a resource the starting record allowed; created in `createOpenCookieBrowserBinding()`'s `createClient`, it reloads if a script the binding started is affected. The reload runs once per browser session for each stored choice and set of purposes left out, recorded in `sessionStorage` under `opencookie.narrowed-start`. It does not run without `sessionStorage`, or in the middle of a choice made in the banner or the choices dialog. A page whose decision store rejects its read, as a store the site supplies can, now shows the launcher, not the banner, until a later read succeeds.
- e7c92c5: A refused Google Consent Mode setup now sends the all-denied default before it throws. The drop-in does so through the page's `gtag` when a mode is invalid, a resource mapping or ads data redaction is given without a mode, or a mapping names an invalid identifier. Core auto's `establishAutoGoogleConsentDefaults` and `create` do so through the input's `command`. Google treats a consent type that was never set as granted, so a Google tag the site loads itself no longer runs as if consented while the setup is broken. Nothing is sent when the page has no `gtag` and the drop-in has no mode, when a `command` or `create`'s `google` option is defined by a getter, or when the `command` is one `establishAutoGoogleConsentDefaults` returned, whose default has already gone out.
- f34b32e: A choice that found the store emptied while an earlier save on the page was still unsettled, by that save's failed cleanup or by another tab, applied the page's own last decision as if it were stored. For example, when a decision restored at load could not be saved again, Accept all was chosen twice before the first save finished, and both saves failed, the page permitted every purpose and reported its save status as `confirmed`, with nothing stored. Now such a choice keeps what the page already permitted and the save status it showed. Accept all is saved as a new choice, and its purposes run only after the save is stored and read back. If that save fails too, nothing new is permitted. An emptied store also never starts a purpose the page had already stopped, including one an opt-out region allows while no decision is stored.
- aa930be: A refusal made on a page whose start could not read the stored decision is now saved. Reject all, or a save with every purpose off, reads the store first and is saved over what it finds: a choice another page left half-saved, or a stored choice the failed read hid. Before, it was not saved, and the next page load completed the earlier choice, an Accept all included. This also covers a browser binding mounted again after site code made a choice in the turn it was first mounted, as React's StrictMode does in development. An Accept all on such a page still never overwrites a stored decision it could not read.
- be1516a: The region profile documentation now says that a page or response carrying the visitor's region must stay out of shared caches, or vary its cache key by region, because a cached page gives the region it was rendered for to every visitor it is served to. It also says that a cookie decision store used with a region profile needs a `maxAgeSeconds`: without one the decision is a session cookie, which the browser deletes when its session ends, so in a listed region the next visit reads as a first visit.
- 7e5116f: A browser binding destroyed in the same turn it was mounted, then mounted again, now takes over a choice whose save was never confirmed, as a page load does: the grant waits for the broadcast port and is then saved. Before, the banner asked again, a choice made there was not saved, and the next page load completed the earlier, unconfirmed choice instead. A stored choice from a policy version the client has no history for is held without permitting anything, so a new choice made there saves over it, and a destroy of that mount deletes the declared storage it does not allow, as after a page load. In core, `adoptStoredDecision` does this only while the client's start could not read the store, no later read has succeeded, and no choice has been made on that client, before or after its start; otherwise it still leaves another tab's unconfirmed choice to that tab.
- 3d94b18: A browser binding mounted again after its client read while no mount existed no longer waits for the site's `broadcast` and `reconcile` before it shows anything. A stored grant it restores now waits for its broadcast as a grant restored on page load does: the mount shows at once, nothing the grant permits starts until the broadcast settles, and the storage the grant permits is kept meanwhile. If the broadcast fails, nothing the grant permits starts, as on a page load, and the mount's `ready` resolves. Before, the mount showed nothing while the site's `broadcast` was pending, never showed when it did not settle, and its `ready` rejected when it failed.

  `adoptStoredDecision()` now resolves `"adopted"` once the adopted state is shown, without waiting for the site's ports. A grant that permits something new is installed as a pending grant and activates after its broadcast without writing. What the tab permitted that the adopted decision does not stops at once: the tab narrows to what both decisions permit, the `reconcile` and `broadcast` ports hear that narrowing before the grant's own broadcast, and a mounted page reloads once when it revokes a resource the page had allowed. What both decisions permit stays: that storage is kept and those scripts do not start again. A grant that cannot activate, because another tab stored something newer or it expired first, settles to what the store holds, still without writing; one left pending while another tab was still saving settles on the next `refresh()` or storage check. A narrower decision no longer rejects when re-blocking a declared resource fails: the failed step is kept, and the next `refresh()` retries it and rejects with that failure while it still fails. The vanilla browser runtime re-blocks declared resources itself after adopting a decision, after the grant's broadcast when the decision also grants something, and when that fails, it reports the failure to `onError` and reloads the page, as a failed adoption did before.

- 8ba5c2d: When the browser refused to save a decision the page restored as it loaded, a choice made next on that page that failed to save as well kept the storage declared in `purposeStores` for every purpose until the next load, even for a purpose the choice left out. The storage of each purpose that choice leaves out is now deleted at once, as for any narrowing. The storage of each purpose it still grants stays until the next load applies whatever is stored.
- 41a0e2f: In a region a region profile lists as opt-out, a choice made from a `subscribe` listener while the page publishes the region's default for the first time now ends the default. A withdrawal there is stored as an objection, as one made after the publication is; before, it answered `"not-applicable"` and the default kept running. Once any choice has ended the default, its own `broadcast` and `reconcile` calls that have not run yet, there or while its `broadcast` call is still pending, no longer run: after a Reject all or a withdrawal none of the default reaches them, and after an Accept all only the grant does. Before, they ran after the choice.

  A withdrawal on a page whose start could not read the stored decision now stores the objection in a listed region when the store holds no decision, because the next page load would apply the region's default. Before, it stored nothing, and the next page load ran the default.

  A call the runtime rejects while a page shows a region's default, such as a save that names a purpose the policy does not have, now ends the default as any attempted choice does: the page permits what it permits without a profile, and `broadcast` and `reconcile` receive that. Before, the page kept the default.

- Updated dependencies [87e4e48]
- Updated dependencies [81965da]
- Updated dependencies [ef248cf]
- Updated dependencies [5f2f503]
- Updated dependencies [a324868]
- Updated dependencies [0795bd4]
- Updated dependencies [e7c92c5]
- Updated dependencies [f34b32e]
- Updated dependencies [7399173]
- Updated dependencies [aa930be]
- Updated dependencies [be1516a]
- Updated dependencies [7e5116f]
- Updated dependencies [3d94b18]
- Updated dependencies [6f7b516]
- Updated dependencies [48e6141]
- Updated dependencies [41a0e2f]
  - @opencookie-dev/core@0.4.0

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
