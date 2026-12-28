---
"@opencookie-dev/vanilla": patch
---

When the stored decision is removed at the moment a page announces the visitor's own choice, the page now notices and reloads. Before, it took the empty store as what it already knew and could keep optional purposes running with nothing stored until the page was loaded again. This applies to the drop-in script, to `bootstrapOpenCookie` with any store, and to the framework packages when the decision is in the storage they provide.
