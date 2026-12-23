---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

The last choice counts, also when it is a refusal that has nothing to change. A "Reject all", an empty save or a withdrawal made right after an acceptance could end as `unchanged` while that acceptance was still waiting, for example for the page start or for an earlier refusal, and the acceptance was then saved and applied. Such a refusal now ends every acceptance made before it, and that acceptance answers `invalidated`. An acceptance withdrawn before anything was stored is not saved, so the visitor is asked again.
