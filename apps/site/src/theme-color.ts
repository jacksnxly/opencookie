const colors = document.querySelectorAll<HTMLMetaElement>(
  'meta[name="theme-color"]',
);
const root = document.documentElement;
const sync = () => {
  const color = getComputedStyle(root).getPropertyValue("--page").trim();
  for (const meta of colors) meta.content = color;
};
new MutationObserver(sync).observe(root, {
  attributes: true,
  attributeFilter: ["data-theme"],
});
document.addEventListener("DOMContentLoaded", sync, { once: true });
