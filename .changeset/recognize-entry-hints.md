---
"opencookie": minor
---

Init follows the local application module in Vite projects, including extensionless entries. It skips external scripts and public assets, and names missing local scripts before writing. It flags sibling modules that take priority over generated imports under the default build settings and recognizes hand edits in React, Vue and Next.js.
