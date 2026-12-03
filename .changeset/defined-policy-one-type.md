---
"@opencookie-dev/core": patch
---

A `DefinedPolicy` typed by one of core's entry points is now accepted where another entry point expects one. Passing the result of `definePolicy` from `@opencookie-dev/core` to an API typed by `/auto`, `/application`, `/reconciliation` or `/domain` no longer fails with TS2741 in a strict consumer, in ESM or CommonJS.
