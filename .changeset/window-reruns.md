---
"opencookie": patch
---

Keep Astro styles on client navigation and respect manual template changes on reruns. An interrupted first run can be finished by running init again, and a missing local stylesheet is restored when its bytes match the page. Custom ports for self-hosted sites must supply the matching stylesheet and `readBytes`.
