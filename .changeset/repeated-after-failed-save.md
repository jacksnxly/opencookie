---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

Save a choice that a visitor makes again while its first save is failing. The second click joined the first one and shared its result, so neither was saved. In a region where a site lists a purpose as opt-out, the next page then ran it again although the visitor had turned it off twice. The second click now tries once more when the first one ends unsaved.
