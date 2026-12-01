---
"@opencookie-dev/vanilla": patch
---

Three gaps in what a cleanup never deletes are closed. A browser binding that is destroyed before its client has read the stored decision, as React's development StrictMode does, no longer deletes the key the client keeps its decision under. The stored refusal is kept, and the next page load restores it instead of asking again. `__Host-` and `__Secure-` match in any case, as browsers match them, so `__HOST-opencookie-consent` is kept and refused like the other spellings. The drop-in and the cleanup trim only spaces and tabs around a cookie, as core does, so a cookie whose name is padded with a no-break space is another cookie, not the decision.
