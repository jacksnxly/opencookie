# @opencookie-dev/core

## 0.4.4

### Patch Changes

- f0926af: The banner's Retry button, and `retryPendingGrant()`, now try once more when they are used while the failing save is still ending. Before, such a press only shared the result of the failed save, so the visitor had to press again. Each press tries at most once more, and nothing is permitted before the choice is stored and read back. A failed `broadcast` is not tried again this way: a repeated choice now reports it, as Retry does, and the next press calls `broadcast` again.

## 0.4.3

0.4.2 was not published to npm. This version carries its changes too.

### Patch Changes

- 6d32076: `createGoogleConsentModeBroadcaster`, and with it the `googleConsentMode` option of the vanilla bootstrap, now refuses a `mode` other than `basic` or `advanced` with a TypeError, after sending the all-denied default. Before, a mistyped mode was kept without a word. The drop-in script already refused one.
- daf7107: In a region the site lists as opt-out, a visitor who makes several choices in a row no longer loses what they turned off when the later choices cannot be saved. Before, a wider choice that failed could clear the stored one although a newer choice, already waiting, turned the same purpose off again. When that one failed too, the next page permitted the purpose by default.
- 65c0570: A tab that keeps a purpose after another tab's choice was stored first now notices when the stored decision is removed, also after an earlier decision ran out in that tab. Before, it could keep that purpose running with nothing stored until the page was loaded again.
- 94b6868: In a region you list as opt-out, a refusal that cannot be saved, for example because the browser's storage is full, no longer brings back a purpose the visitor had already turned off. Before, it could clear the older choice, and the next page then permitted the region's default: a visitor who had saved only "comfort" got analytics again. The older choice now stays. It is cleared when it denies nothing of that default, or when it allows more than the default does under Global Privacy Control and the default brings back nothing it denied. A purpose it allowed then stays allowed on the next page, until a refusal can be saved. The same goes for a choice that was still being saved when the visitor refused: the next page finishes saving it and sends its receipt.
- aa38c41: In a region you list as opt-out, a choice that cannot be saved, for example because the browser's storage is full, no longer brings back a purpose that both it and the choice before it had turned off. Before, the older choice could be cleared, and the next page then permitted the region's default: a visitor who had saved only "comfort" and then only "marketing" got analytics. The older choice now stays, and what it allowed stays allowed on the next page, until a choice can be saved. A new choice that was stored although the store reported a failure is no longer cleared either when it turned off a purpose of that default: the next page applies it. The one-line drop-in has a single purpose and was not affected.
- eed2ff3: A refusal that cannot be saved no longer leaves an earlier acceptance behind when that acceptance is still being written. With a store of your own that answers slowly, its write could land after the refusal had cleared the store, and the next page then permitted what the visitor had refused. Such a write is now cleared as soon as it ends, and the refusal does not wait for it. The built-in browser storage writes at once and was not affected by this.

  In a region you list as opt-out, a late choice that denies one of the purposes that are on by default there stays, as before: clearing it would permit that purpose on the next page.

- With a slow consent store, frames could keep running and Google Consent Mode could keep reporting permission until a withdrawal was saved. OpenCookie now removes the affected frames and sends the denial as soon as the visitor withdraws permission. After an acceptance that could not be saved, a refusal can still wait for the store first. New permissions still take effect after the choice is stored and verified.
- 0743e69: A site's own `broadcast` or `reconcile` callback that refuses while it applies a choice no longer leaves the page without an answer. When the stored choice had changed in the meantime, because another tab saved one or because the page was cleaning up after a failed save, the choice and the refusal waited for each other. Neither was answered, and a later "Accept all" on that page had no effect until a reload. The refusal is now saved over what the store holds.
- 55f0f06: A stored refusal now stays stored on a page outside the regions a site lists as opt-out when a newer refusal cannot be saved there, for example because the browser's storage is full and the policy has changed since. Before, the failed save cleared it, and a later page in a listed region permitted that region's default again. When there was nothing to clear, the result of such a failed refusal no longer names `denial-clear-failed`.
- 24dffea: The contract for a custom `DecisionStore` now says that a `compareAndSet` which rejects must not store its candidate later, for example when a request timed out and completes on the server afterwards. An acceptance stored that late could replace a newer refusal. The built-in stores never do this.
- 93ce9f9: Save a choice that a visitor makes again while its first save is failing. The second click joined the first one and shared its result, so neither was saved. In a region where a site lists a purpose as opt-out, the next page then ran it again although the visitor had turned it off twice. The second click now tries once more when the first one ends unsaved.
- 8bfce3f: A withdrawal that repeats an earlier one now sends its receipt when it is stored as a new decision, because another tab had stored a different choice in between. Before, the decision was saved but the receipt callback did not hear of it.
- c154aab: A choice that was saved and took effect now sends its receipt also when the visitor replaces it before its last steps have run, for example with a second choice right after the first. Until now the receipt callback never heard of the first one. The newer choice does not wait for that receipt, so a receipt callback that fails there is not reported in the first choice's answer. In every other case the receipts are the same as before.
- 811a4c1: An acceptance no longer stays stored when the visitor refuses twice in a row while a slow store of your own is still answering. This needed an earlier refusal that could not be saved. The acceptance was then stored after the first new refusal, the second one did not know of it, and the next page permitted what the visitor had refused. The built-in browser storage answers at once and was not affected by this.
- 71f0689: An acceptance that a store of your own had saved but could not read back no longer stays stored when the visitor refuses twice in a row. As in the case with a slow store, this needed an earlier refusal that could not be saved: the page took the acceptance for not stored, the second refusal did not look for it, and the next page permitted what the visitor had refused. The built-in browser storage answers at once and was not affected by this.

## 0.4.2

0.4.1 was not published to npm. This version carries its changes too.

### Patch Changes

- 3695059: `reconcile` no longer hears an acceptance before it counts. When a callback was still busy with a refusal and the visitor accepted again, the end of that callback passed the new acceptance to `reconcile` at once, although it was still being saved. A tracker could start early, also for an acceptance that then failed to save. `reconcile` now hears it only from the acceptance's own steps, once the stored choice has been read back. Until then a `reconcile` that ends late hears what still counts, usually nothing. An acceptance that failed or was replaced while a repeated `broadcast` was still running no longer reaches `reconcile` either.
- a7e8373: A `broadcast` or `reconcile` that fails on a refusal is called again. The refusal was saved and reported as `degraded`, but the callback never heard it again before the next page load, so a tracker that only this callback stops could keep running. The next `refresh()` now repeats the refusal to the callback that failed, and rejects if it fails again. A second refusal repeats it as well and waits for the callback, unless a repeat is already under way. It saves nothing, sends no second receipt and still answers `unchanged`. Neither waits for an acceptance that is still being applied. An acceptance made during the repeat starts once the callback has answered.
- 5f55281: The last choice counts, also when it is a refusal that has nothing to change. A "Reject all", an empty save or a withdrawal made right after an acceptance could end as `unchanged` while that acceptance was still waiting, for example for the page start or for an earlier refusal, and the acceptance was then saved and applied. Such a refusal now ends every acceptance made before it, and that acceptance answers `invalidated`. An acceptance withdrawn before anything was stored is not saved, so the visitor is asked again.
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

## 0.4.1

### Patch Changes

- 94532cc: An acceptance made while a refusal is still blocking another tab's grant now reaches `reconcile`, and `pendingGrant` clears. Before, the page reported the acceptance as confirmed, but a site that starts its services from `reconcile` left them off until the next choice or page load.
- 76a8d9a: A refusal is stored even when your `broadcast` or `reconcile` never answers. On a page that announces a stored acceptance to your ports, a Reject, Save or Withdraw waited for those ports. If one never answered, the choice was not saved, and the next page load applied the old acceptance again. A refusal now ends that wait, so it is stored, other open tabs hear it, and what the refused services stored is deleted.
- b1216bd: In a region a region profile lists as opt-out, an objection that leaves every purpose off (Reject all, a save with every purpose off, or a withdrawal while the default applies) now lasts 366 days, or the consent duration when that is longer, before the visitor is asked again with nothing running. The drop-in's decision cookie lives 400 days there, or the consent duration when that is longer, so an objection that has ended is read and asked about instead of reading as a first visit, where the default runs. A choice that leaves a purpose on, and an objection outside a listed region, keep the consent duration. A Reject all in a listed region also renews a shorter refusal that is still active, such as one stored by an earlier version, so it lasts 366 days from then.
- 11cea10: A refusal made while the page announces a stored acceptance is now the first thing `opencookie:change` reports on a site that creates its own client and calls `mountOpenCookie`. Before, while `reconcile` had not answered, the page dispatched the old purposes after the visitor refused, and the refusal right after, so a listener could start a vendor in between. On every entry point, Reject all, a save with every purpose off and a withdrawal are also stored when another tab saved a newer choice and your `broadcast` never answers; a save that keeps some purposes still waits in that case. The consent bar also comes back when a visitor saves unchanged settings while the announcement still runs.

## 0.4.0

### Minor Changes

- 6f7b516: The server reader takes `policyHistory`, the same list the browser takes, so a decision made under an earlier policy version permits on the server the purposes the change left unaffected, as in the browser.

### Patch Changes

- 87e4e48: `createGoogleConsentModeBroadcaster` now sends the all-denied Consent Mode default through its `command` before it refuses its options: an `adsDataRedaction` that is not a boolean, or a `waitForUpdateMs` that is not a positive integer or is set in basic mode, the default. It then throws the same error as before. Only the default goes out, never the wait time or the ads data redaction setting, and only through a `command` function the options hold as their own plain property: one that is inherited, as a class method is, or defined by a getter gets nothing, as does a `command` that is not a function. Vanilla's `bootstrapOpenCookie` and `bootstrapOpenCookieFromHead` pass these refusals on, so their `googleConsentMode` option now sends the default first too. Core auto's `establishAutoGoogleConsentDefaults` and `create` still send exactly one default for such a refusal, and nothing through a command `establishAutoGoogleConsentDefaults` returned.
- 81965da: Core's CommonJS application declarations (`application.d.cts`) now read `ConsentPolicyReconciliation` from `@opencookie-dev/core/reconciliation`, as the ESM declarations do, instead of declaring their own copy. A CommonJS TypeScript consumer now sees one declaration of the type through `/application` and `/reconciliation`, as an ESM consumer does. Nothing changes at runtime.
- ef248cf: A choice made in a tab after another tab changed the stored decision used to leave that tab permitting nothing. When another tab's write changes the stored decision before a choice made in this tab is written, the tab reads the stored decision again. It keeps permitting what its last decision, the stored decision and the choice all grant, and while another tab's choice is still being saved, only what that choice grants too. It starts nothing new before its own write is read back, and stops what the stored decision refuses, so `purposeStores` keeps a vendor's storage while the stored decision still grants the purpose. A different choice made next in that tab still deletes that storage once before it is applied. If the stored decision is removed later, `adoptStoredDecision()` counts that as a change for a tab that kept a purpose this way, so the browser runtime reloads the page rather than keep running it with nothing stored. When it cannot read the stored decision, or finds none, it keeps nothing, as before. A retry of the choice that finds another tab's write, or a stored value that is not a valid decision, follows the same rule. A retry whose read of the store fails keeps what the tab permits, and one that finds no stored decision writes the choice.
- 5f2f503: A site can now ask for Consent Mode ads data redaction from the drop-in, with `data-oc-google-ads-data-redaction="true"`, or by passing `adsDataRedaction: true` on core auto's Google input. Google then receives `gtag("set", "ads_data_redaction", true)` right after the denied default. The call stays off unless the site asks for it, and if it fails the defaults are not established. If the rest of the Google setup is valid, any value other than `"true"`, `"false"` or a blank one stops the drop-in after it sends the denied default.
- a324868: A stored decision the browser runtime reads as expired is now removed from the store when it refuses no purpose, just after the expiry steps when a page is open and otherwise when the next page runs, so a server that reads the same cookie stops permitting at that point and the next load starts as a first visit. The page keeps showing the expiry and asks again. A decision that refuses any purpose stays stored, on every page, so a later page in a region the site's region profile lists as opt-out still reads the refusal and asks again. A page in such a region keeps any expired decision. Each page judges the region for itself, so a page that does not resolve a listed region removes a decision that refuses nothing, and the next page in the listed region then runs the region's default, as on a first visit. A withdrawal or a choice still being saved is never removed.

  `adoptStoredDecision()` now answers `"unchanged"` for an empty store when the tab holds no stored decision, or only one it read as expired, where it answered `"unavailable"`.

- 0795bd4: When the browser refused to save a decision the page restored as it loaded, and a later choice failed to save as well, an Accept all (or the same choice) that also failed permitted everything the stored decision had granted, with nothing stored. The same thing happened on a page whose decision had loaded normally, after a narrower choice failed to save: Accept all, or the same choice, also failed and put those purposes back with nothing stored. Any choice that failed to save while a Reject all was still reading the stored decision did the same with the purposes it shared with that decision. A choice that fails to save now permits only what the page already permitted, until it is stored and read back, and the next successful save permits it. When the page permits less than the stored decision, for example after a choice that failed to save or while another choice is still being saved, choosing the stored decision again is now saved again and reported committed, not unchanged.
- e7c92c5: A refused Google Consent Mode setup now sends the all-denied default before it throws. The drop-in does so through the page's `gtag` when a mode is invalid, a resource mapping or ads data redaction is given without a mode, or a mapping names an invalid identifier. Core auto's `establishAutoGoogleConsentDefaults` and `create` do so through the input's `command`. Google treats a consent type that was never set as granted, so a Google tag the site loads itself no longer runs as if consented while the setup is broken. Nothing is sent when the page has no `gtag` and the drop-in has no mode, when a `command` or `create`'s `google` option is defined by a getter, or when the `command` is one `establishAutoGoogleConsentDefaults` returned, whose default has already gone out.
- f34b32e: A choice that found the store emptied while an earlier save on the page was still unsettled, by that save's failed cleanup or by another tab, applied the page's own last decision as if it were stored. For example, when a decision restored at load could not be saved again, Accept all was chosen twice before the first save finished, and both saves failed, the page permitted every purpose and reported its save status as `confirmed`, with nothing stored. Now such a choice keeps what the page already permitted and the save status it showed. Accept all is saved as a new choice, and its purposes run only after the save is stored and read back. If that save fails too, nothing new is permitted. An emptied store also never starts a purpose the page had already stopped, including one an opt-out region allows while no decision is stored.
- 7399173: A withdrawal or a save made on a page whose start could not read the stored decision is now saved. Each reads the store first. A withdrawal withdraws the choice the next page load would apply, a choice another page left half-saved included; when that choice records no grant, a refusal or no choice at all, it stores nothing. A save stores what the visitor turned off over that choice and keeps off each purpose the choice refused, because the visitor chose without seeing it; with no choice stored, or only one past its expiry, the save is stored as chosen. Before, the withdrawal changed nothing and the save was not stored, so the next page load applied the earlier choice, an Accept all included. Accept all on such a page still never overwrites a stored decision it could not read.

  After such a save, the banner names the purposes it kept off in an alert, with Settings to turn them on and Close to leave them off. Its text is the new optional copy text `keptOff`, in English and in both German copies. A site's own copy without it shows the English text, so copies written before it still load. `VANILLA_COPY_EN`, `VANILLA_COPY_DE` and `VANILLA_COPY_DE_DU` are now typed `Required<VanillaOpenCookieCopy>`.

- aa930be: A refusal made on a page whose start could not read the stored decision is now saved. Reject all, or a save with every purpose off, reads the store first and is saved over what it finds: a choice another page left half-saved, or a stored choice the failed read hid. Before, it was not saved, and the next page load completed the earlier choice, an Accept all included. This also covers a browser binding mounted again after site code made a choice in the turn it was first mounted, as React's StrictMode does in development. An Accept all on such a page still never overwrites a stored decision it could not read.
- be1516a: The region profile documentation now says that a page or response carrying the visitor's region must stay out of shared caches, or vary its cache key by region, because a cached page gives the region it was rendered for to every visitor it is served to. It also says that a cookie decision store used with a region profile needs a `maxAgeSeconds`: without one the decision is a session cookie, which the browser deletes when its session ends, so in a listed region the next visit reads as a first visit.
- 7e5116f: A browser binding destroyed in the same turn it was mounted, then mounted again, now takes over a choice whose save was never confirmed, as a page load does: the grant waits for the broadcast port and is then saved. Before, the banner asked again, a choice made there was not saved, and the next page load completed the earlier, unconfirmed choice instead. A stored choice from a policy version the client has no history for is held without permitting anything, so a new choice made there saves over it, and a destroy of that mount deletes the declared storage it does not allow, as after a page load. In core, `adoptStoredDecision` does this only while the client's start could not read the store, no later read has succeeded, and no choice has been made on that client, before or after its start; otherwise it still leaves another tab's unconfirmed choice to that tab.
- 3d94b18: A browser binding mounted again after its client read while no mount existed no longer waits for the site's `broadcast` and `reconcile` before it shows anything. A stored grant it restores now waits for its broadcast as a grant restored on page load does: the mount shows at once, nothing the grant permits starts until the broadcast settles, and the storage the grant permits is kept meanwhile. If the broadcast fails, nothing the grant permits starts, as on a page load, and the mount's `ready` resolves. Before, the mount showed nothing while the site's `broadcast` was pending, never showed when it did not settle, and its `ready` rejected when it failed.

  `adoptStoredDecision()` now resolves `"adopted"` once the adopted state is shown, without waiting for the site's ports. A grant that permits something new is installed as a pending grant and activates after its broadcast without writing. What the tab permitted that the adopted decision does not stops at once: the tab narrows to what both decisions permit, the `reconcile` and `broadcast` ports hear that narrowing before the grant's own broadcast, and a mounted page reloads once when it revokes a resource the page had allowed. What both decisions permit stays: that storage is kept and those scripts do not start again. A grant that cannot activate, because another tab stored something newer or it expired first, settles to what the store holds, still without writing; one left pending while another tab was still saving settles on the next `refresh()` or storage check. A narrower decision no longer rejects when re-blocking a declared resource fails: the failed step is kept, and the next `refresh()` retries it and rejects with that failure while it still fails. The vanilla browser runtime re-blocks declared resources itself after adopting a decision, after the grant's broadcast when the decision also grants something, and when that fails, it reports the failure to `onError` and reloads the page, as a failed adoption did before.

- 48e6141: A reader made by `createConsentCookieReader` checks the installed policy and its `policyHistory` once, when it is created. A read no longer defines the policy again or re-derives its digests. On one laptop, 1,000 reads of a decision under a 100-purpose policy took 7.6 ms each before this change and 0.9 ms after.
- 41a0e2f: In a region a region profile lists as opt-out, a choice made from a `subscribe` listener while the page publishes the region's default for the first time now ends the default. A withdrawal there is stored as an objection, as one made after the publication is; before, it answered `"not-applicable"` and the default kept running. Once any choice has ended the default, its own `broadcast` and `reconcile` calls that have not run yet, there or while its `broadcast` call is still pending, no longer run: after a Reject all or a withdrawal none of the default reaches them, and after an Accept all only the grant does. Before, they ran after the choice.

  A withdrawal on a page whose start could not read the stored decision now stores the objection in a listed region when the store holds no decision, because the next page load would apply the region's default. Before, it stored nothing, and the next page load ran the default.

  A call the runtime rejects while a page shows a region's default, such as a save that names a purpose the policy does not have, now ends the default as any attempted choice does: the page permits what it permits without a profile, and `broadcast` and `reconcile` receive that. Before, the page kept the default.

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
