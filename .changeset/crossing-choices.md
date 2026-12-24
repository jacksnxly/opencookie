---
"@opencookie-dev/vanilla": patch
---

A tab now stops what a "yes" started when a "no" in another open tab crossed it. Both choices can be stored as the same revision of one record, and the tab then took the "no" for the decision it already had: it did not reload, so a script it had started ran on until the next page load, and a banner mounted on your own client did not take the "no" over at all.
