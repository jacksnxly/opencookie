---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refusal made while your own `broadcast` or `reconcile` still applies an acceptance now has the last word there. If such a callback loads a script first, it finished the acceptance after it had heard the refusal, so a tracker could keep running although the refusal was saved. The callback now hears the refusal again once it has finished, or failed, the acceptance. It can therefore hear the same refusal more than once. The promise of that `acceptAll()` or `savePreferences()` resolves after the second call. A callback that awaits `refresh()` while an acceptance is still being applied no longer waits for the retry of a callback that failed, because that retry only runs after the acceptance.
