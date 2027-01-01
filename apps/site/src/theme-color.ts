const themeColor = document.querySelector('meta[name="theme-color"]');
const sync = () =>
  themeColor?.setAttribute(
    "content",
    getComputedStyle(document.documentElement)
      .getPropertyValue("--page")
      .trim(),
  );
new MutationObserver(sync).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme"],
});
document.addEventListener("DOMContentLoaded", sync, { once: true });
