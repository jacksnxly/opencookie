---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A tab that keeps a purpose after another tab's choice was stored first now notices when the stored decision is removed, also after an earlier decision ran out in that tab. Before, it could keep that purpose running with nothing stored until the page was loaded again.
