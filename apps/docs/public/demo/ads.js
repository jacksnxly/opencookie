/* global document */
// Ported from direction B in the OpenCookie design prototype.
(() => {
  const space = document.querySelector('[data-draw="marketing"]');
  if (!space) return;

  const ad = document.createElement("strong");
  ad.textContent = "Your ad here.";
  space.append(ad);
})();
