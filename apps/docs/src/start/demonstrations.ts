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
  const count = String(awake);
  if (score && score.textContent !== count) {
    score.textContent = count;
    score.setAttribute("data-count", count);
  }
}

export function describeDecision(
  answered: boolean,
  permitted: readonly { name: string; drawn: boolean; settled: boolean }[],
  all: boolean,
) {
  if (!answered) return "No answer yet. Everything stays asleep.";
  if (permitted.length === 0) return "You said no. Nothing was loaded.";
  if (permitted.some(({ drawn, settled }) => !drawn && !settled)) return "";

  const awake = permitted.filter(({ drawn }) => drawn).map(({ name }) => name);
  const failed = permitted
    .filter(({ drawn }) => !drawn)
    .map(({ name }) => name);
  if (all && failed.length === 0) return "You said yes. All four are awake.";
  const summary = awake.length ? `Awake: ${awake.join(", ")}.` : "";
  if (failed.length === 0) return summary;
  const failure = `${failed.length === 1 ? failed[0] : failed.length} could not load.`;
  if (all) return `You said yes. ${failure}`;
  return summary ? `${summary} ${failure}` : failure;
}
