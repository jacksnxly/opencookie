/* global document */
// Ported from direction B in the OpenCookie design prototype.
// One local demonstration visit. The chart uses illustrative values.
(() => {
  const chart = document.querySelector('[data-draw="statistics"]');
  if (!chart) return;

  const label = document.createElement("span");
  label.className = "demo-visit";
  label.textContent = "1 visit";

  const bars = document.createElement("span");
  bars.className = "demo-bars";
  for (let index = 0; index < 18; index += 1) {
    const bar = document.createElement("i");
    bar.style.height = `${18 + 14 * Math.sin(index / 2.1) + index * 2.2}%`;
    bars.append(bar);
  }
  chart.append(label, bars);
})();
