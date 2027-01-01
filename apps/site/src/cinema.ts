const comparison = document.querySelector<HTMLElement>("[data-comparison]");
const range = comparison?.querySelector("input");
const picture = comparison?.querySelector(".cinema-picture");
const rejected = comparison?.querySelector<HTMLElement>(
  '[data-state-label="rejected"]',
);
const accepted = comparison?.querySelector<HTMLElement>(
  '[data-state-label="accepted"]',
);

if (comparison && range && picture && rejected && accepted) {
  const both = picture.getAttribute("aria-label") ?? "";
  const update = () => {
    const value = range.valueAsNumber;
    comparison.style.setProperty("--seam", `${value}%`);
    range.setAttribute(
      "aria-valuetext",
      `${value}% rejected, ${100 - value}% accepted`,
    );
    rejected.hidden = value === 0;
    accepted.hidden = value === 100;
    picture.setAttribute(
      "aria-label",
      value === 0
        ? "Example cinema with consent accepted. The trailer, map and statistics are visible."
        : value === 100
          ? "Example cinema with consent rejected. The trailer, map and statistics are asleep."
          : both,
    );
  };
  range.addEventListener("input", update);
  update();
  range.hidden = false;
}
