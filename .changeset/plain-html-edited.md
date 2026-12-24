---
"opencookie": patch
---

Running `opencookie init` again on a plain HTML page whose `data-oc-*` settings or optional resources were edited now leaves the page as it is. Before, it stopped with a conflict. A changed loader address or checksum is still refused.
