---
"@opencookie-dev/core": patch
---

Core's CommonJS application declarations (`application.d.cts`) now read `ConsentPolicyReconciliation` from `@opencookie-dev/core/reconciliation`, as the ESM declarations do, instead of declaring their own copy. A CommonJS TypeScript consumer now sees one declaration of the type through `/application` and `/reconciliation`, as an ESM consumer does. Nothing changes at runtime.
