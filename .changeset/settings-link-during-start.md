---
"@opencookie-dev/vanilla": patch
---

Your own `data-oc-open-preferences` link now opens the choices while the page is still announcing a returning visitor's stored choice. Until now the click was ignored until your `broadcast` had finished, so the link never worked on a page where it did not finish.
