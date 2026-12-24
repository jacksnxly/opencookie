---
"opencookie": patch
---

Running `opencookie init` again on a plain HTML page whose `data-oc-*` settings or optional resources were edited now leaves the page as it is. Before, it stopped with a conflict. Another loader address, a script type under which the loader does not run, or a checksum other than this release's is still refused. On a page an earlier release set up, only the form of the checksum is checked.
