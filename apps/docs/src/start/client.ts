import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "@opencookie-dev/vanilla";
import { renderDemonstrations } from "./demonstrations";
import { options, storageKey } from "./options";

const stage = document.querySelector<HTMLElement>("[data-stage]");
const slot = stage?.querySelector("[data-window]");

if (stage && slot) {
  let permitted: ReadonlySet<string> = new Set();
  const render = () => renderDemonstrations(stage, permitted);

  // The runtime reports confirmed permission. A separate observer waits
  // for the approved script to draw, including when a choice is restored.
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    permitted = new Set(
      (event as CustomEvent<OpenCookieChangeDetail>).detail.permitted,
    );
    render();
  });
  const drawings = new MutationObserver(render);
  for (const drawing of stage.querySelectorAll("[data-draw]")) {
    drawings.observe(drawing, { childList: true });
  }

  const mounted = bootstrapOpenCookie({ ...options, launcher: false });
  const root = document.querySelector("[data-oc-root]");
  if (root) {
    slot.append(root);
    // The released window uses the eyebrow copy for the ungrouped legend too.
    const labelPurposeGroup = () => {
      const legend = root.querySelector(".oc-purposes > legend");
      if (legend?.textContent === options.copy.eyebrow)
        legend.textContent = "Privacy choices";
    };
    new MutationObserver(labelPurposeGroup).observe(root, {
      childList: true,
      subtree: true,
    });
    labelPurposeGroup();
  }
  const releaseReserve = () =>
    slot.querySelector(".demo-window-reserve")?.remove();
  // On a failed read the runtime keeps the demos blocked and owns recovery.
  void mounted.ready.then(releaseReserve, () => {
    releaseReserve();
    render();
  });

  stage.querySelector("[data-start-over]")?.addEventListener("click", () => {
    try {
      localStorage.removeItem(storageKey);
      location.reload();
    } catch {
      const status = stage.querySelector("[data-reset-status]");
      if (status)
        status.textContent =
          "Could not clear the choice. Use Change choice to review it.";
    }
  });
}

const copy = document.querySelector<HTMLButtonElement>("[data-copy-command]");
const copyStatus = document.querySelector("[data-copy-status]");
const command = document.querySelector("[data-install-command]")?.textContent;
if (copy && copyStatus && command) {
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(command);
      copy.textContent = "Copied";
      copyStatus.textContent = "Install command copied.";
    } catch {
      copyStatus.textContent =
        "Could not copy the command. Select and copy the command text.";
    }
  });
}
