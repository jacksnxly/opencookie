---
"@opencookie-dev/core": patch
---

The contract for a custom `DecisionStore` now says that a `compareAndSet` which rejects must not store its candidate later, for example when a request timed out and completes on the server afterwards. An acceptance stored that late could replace a newer refusal. The built-in stores never do this.
