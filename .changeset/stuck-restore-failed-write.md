---
"@opencookie-dev/vanilla": patch
---

When the browser refused to save a decision the page restored as it loaded, a choice made next on that page that failed to save as well kept the storage declared in `purposeStores` for every purpose until the next load, even for a purpose the choice left out. The storage of each purpose that choice leaves out is now deleted at once, as for any narrowing. The storage of each purpose it still grants stays until the next load applies whatever is stored.
