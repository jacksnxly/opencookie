import { bootstrapOpenCookie } from "@opencookie-dev/vanilla";
import { Window } from "happy-dom";
import { options } from "./options";

const sampleCopy = {
  ...options.copy,
  title: "Your choice",
  description:
    "We only load these extras if you say yes. You can change your mind at any time.",
};

export async function renderWindowPreview(copy = sampleCopy) {
  const window = new Window({ url: "https://docs.opencookie.dev/" });
  try {
    const mounted = bootstrapOpenCookie({
      ...options,
      document: window.document as unknown as Document,
      copy,
    });
    try {
      await mounted.ready;
      const source = window.document.querySelector(".oc-bar");
      if (!source) throw new Error("The runtime did not render a preview bar.");
      const bar = source.cloneNode(true);

      // The image alternative labels the entire picture. The live window
      // alone owns dialog semantics, actions and element IDs.
      bar.removeAttribute("role");
      bar.removeAttribute("aria-labelledby");
      bar.removeAttribute("aria-describedby");
      bar.removeAttribute("tabindex");
      for (const element of bar.querySelectorAll("[id], [data-oc-action]")) {
        element.removeAttribute("id");
        element.removeAttribute("data-oc-action");
      }
      const style = window.document.querySelector("style[data-opencookie]");
      if (!style?.textContent)
        throw new Error("The runtime did not render preview styles.");
      return { markup: bar.outerHTML, css: style.textContent };
    } finally {
      mounted.destroy();
    }
  } finally {
    await window.happyDOM.close();
  }
}
