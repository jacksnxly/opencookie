import {
  bootstrapOpenCookie,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "@opencookie-dev/vanilla";
import { describeDecision, renderDemonstrations } from "./demonstrations";
import { demonstrations, options, storageKey } from "./options";

const stage = document.querySelector<HTMLElement>("[data-stage]");
const slot = stage?.querySelector("[data-window]");

if (stage && slot) {
  let permitted: ReadonlySet<string> = new Set();
  const settled = new Set<string>();
  const names = Object.entries(demonstrations);
  const status = stage.querySelector("[data-decision-status]");
  let summaryFrame = 0;
  const render = () => {
    renderDemonstrations(stage, permitted);
    summarize();
  };
  const finishDemo = (event: Event) => {
    if (!(event.target instanceof HTMLScriptElement)) return;
    for (const [id] of names) {
      if (event.target.dataset["ocActiveResource"] !== `${id}-file`) continue;
      settled.add(id);
      render();
      break;
    }
  };
  document.addEventListener("load", finishDemo, true);
  document.addEventListener("error", finishDemo, true);

  // The runtime reports confirmed permission. A separate observer waits
  // for the approved script to draw, including when a choice is restored.
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    const next = new Set(
      (event as CustomEvent<OpenCookieChangeDetail>).detail.permitted,
    );
    for (const id of permitted) if (!next.has(id)) settled.delete(id);
    permitted = next;
    render();
  });
  const drawings = new MutationObserver(render);
  for (const drawing of stage.querySelectorAll("[data-draw]")) {
    drawings.observe(drawing, { childList: true });
  }

  const mounted = bootstrapOpenCookie({ ...options, launcher: false });
  const root = document.querySelector("[data-oc-root]");
  if (root) slot.append(root);

  function summarize() {
    if (summaryFrame) return;
    summaryFrame = requestAnimationFrame(() => {
      summaryFrame = 0;
      if (!stage || !slot || !status) return;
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
        Boolean(record) &&
        (state === "active" || state === "withdrawn") &&
        !lastPersistenceStatus?.startsWith("failed");
      stage.toggleAttribute("data-confirmed-choice", answered);
      stage.removeAttribute("data-returning");
      if (slot.querySelector("[data-oc-root] .oc-bar")) return;
      const allowed = names.filter(([id]) =>
        runtime.permittedPurposeIds.includes(id),
      );
      const message = describeDecision(
        answered,
        allowed.map(([id, demo]) => ({
          name: demo.name,
          drawn:
            stage
              .querySelector(`[data-demo="${id}"]`)
              ?.getAttribute("data-state") === "running",
          settled: settled.has(id),
        })),
        allowed.length === names.length,
      );
      if (status.textContent !== message) status.textContent = message;
    });
  }
  const releaseReserve = () => {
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

for (const block of document.querySelectorAll("[data-command-block]")) {
  const copy = block.querySelector<HTMLButtonElement>("[data-copy-command]");
  const copyStatus = block.querySelector("[data-copy-status]");
  const command = block.querySelector("[data-install-command]")?.textContent;
  if (!copy || !copyStatus || !command) continue;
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
