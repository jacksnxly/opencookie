const comparison = document.querySelector<HTMLElement>("[data-comparison]");
const range = comparison?.querySelector("input");
if (comparison && range) {
  const update = () => {
    comparison.style.setProperty("--seam", `${range.valueAsNumber}%`);
    range.setAttribute(
      "aria-valuetext",
      `${range.valueAsNumber}% rejected, ${100 - range.valueAsNumber}% accepted`,
    );
  };
  range.addEventListener("input", update);
  update();
  range.hidden = false;
}
