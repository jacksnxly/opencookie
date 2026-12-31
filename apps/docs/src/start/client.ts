import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "@opencookie-dev/vanilla";
import { renderDemonstrations } from "./demonstrations";
import { demonstrations, options, storageKey } from "./options";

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
  if (root) slot.append(root);

  const status = stage.querySelector("[data-decision-status]");
  const preferences = stage.querySelector("[data-oc-open-preferences]");
  let summaryFrame = 0;
  const summarize = () => {
    if (summaryFrame) return;
    summaryFrame = requestAnimationFrame(() => {
      summaryFrame = 0;
      if (
        !status ||
        !preferences ||
        slot.querySelector("[data-oc-root] .oc-bar")
      )
        return;
      const {
        record,
        runtime,
        grantActivation,
        pendingGrant,
        lastPersistenceStatus,
      } = mounted.client.getSnapshot();
      if (pendingGrant || grantActivation === "pending") return;
      const state = runtime.consentEvaluation.status;
      const answered =
        record &&
        (state === "active" || state === "withdrawn") &&
        !lastPersistenceStatus?.startsWith("failed");
      const awake = Object.entries(demonstrations).filter(([id]) =>
        runtime.permittedPurposeIds.includes(id),
      );
      let message = "No answer yet. Everything stays asleep.";
      if (answered) {
        if (awake.length === 0) message = "You said no. Nothing was loaded.";
        else if (awake.length === Object.keys(demonstrations).length)
          message = "You said yes. All four are awake.";
        else
          message = `Awake: ${awake.map(([, demo]) => demo.name).join(", ")}.`;
      }
      if (status.textContent !== message) status.textContent = message;
      const label = answered ? "Change choice" : "Choose";
      if (preferences.textContent !== label) preferences.textContent = label;
    });
  };
  const releaseReserve = () => {
    stage.removeAttribute("data-returning");
    slot.querySelector(".demo-window-reserve")?.remove();
    mounted.client.subscribe(summarize);
    // Dismiss is local to the window and does not publish a consent decision.
    new MutationObserver(summarize).observe(slot, {
      childList: true,
      subtree: true,
    });
    summarize();
  };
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
