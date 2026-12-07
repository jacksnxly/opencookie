---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refusal made on a page whose start could not read the stored decision is now saved. Reject all, or a save with every purpose off, reads the store first and is saved over what it finds: a choice another page left half-saved, or a stored choice the failed read hid. Before, it was not saved, and the next page load completed the earlier choice, an Accept all included. This also covers a browser binding mounted again after site code made a choice in the turn it was first mounted, as React's StrictMode does in development. An Accept all on such a page still never overwrites a stored decision it could not read.
