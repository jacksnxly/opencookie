/** A permitted demo only looks awake once its script has drawn something. */
export function renderDemonstrations(
  stage: HTMLElement,
  permitted: ReadonlySet<string>,
) {
  let awake = 0;
  for (const panel of stage.querySelectorAll<HTMLElement>("[data-demo]")) {
    const running =
      permitted.has(panel.dataset.demo ?? "") &&
      Boolean(panel.querySelector("[data-draw]")?.firstElementChild);
    const state = running ? "running" : "asleep";
    if (running) awake += 1;
    panel.dataset.state = state;
    const label = panel.querySelector("[data-state-text]");
    if (label && label.textContent !== state) label.textContent = state;
  }
  const score = stage.querySelector("[data-count]");
  if (score && score.textContent !== String(awake))
    score.textContent = String(awake);
}
