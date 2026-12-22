---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refusal is stored even when your `broadcast` or `reconcile` never answers. On a page that announces a stored acceptance to your ports, a Reject, Save or Withdraw waited for those ports. If one never answered, the choice was not saved, and the next page load applied the old acceptance again. A choice now ends that wait, so the refusal is stored, other open tabs hear it, and what the refused services stored is deleted.
