import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { startAutoBootstrap } from "./auto-bootstrap.js";
import {
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// The drop-in hears each reconcile effect once core's enforcement of it has
// settled, and takes only an effect for the pending grant's own transition
// for a correction. A grant is reconciled once it is stored and no longer
// pending, so its effect is not one, even when its script cannot start: core
// passes that effect to the drop-in all the same and reports the decision
// degraded, and the stored grant stays permitted. The page hears the grant
// once, as for any grant, with nothing revoked. Were the drop-in to take this
// effect for a correction, it would only announce the same grant earlier,
// before the bar closes; no order between the two is promised, so this test
// leaves it open.

const NOW = 1_700_000_000_000;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// The page refuses to insert a script's executable clone, as a page whose own
// guard intercepts inserted scripts can, so the script cannot start.
function refuseExecutableClones(document: Document): readonly string[] {
  const { body } = document;
  const nativeInsertBefore = body.insertBefore.bind(body);
  const refused: string[] = [];
  body.insertBefore = ((node: Node, child: Node | null) => {
    const resourceId =
      node.nodeType === 1
        ? (node as Element).getAttribute("data-oc-active-resource")
        : null;
    if (resourceId !== null) {
      refused.push(resourceId);
      throw new Error("The page refused the script.");
    }
    return nativeInsertBefore(node, child);
  }) as typeof body.insertBefore;
  return refused;
}

// A drop-in page with a blocked analytics script, on a first visit. The
// visitor accepts all, and the page refuses to insert the script, so the
// grant is stored but its script cannot start.
async function acceptWithRefusedScript() {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML =
    '<main></main><script type="text/plain" data-src="https://tracker.example.test/t.js" data-oc-resource="tracker" data-oc-category="analytics"></script>';
  const document = window.document as unknown as Document;
  const reload = vi
    .spyOn(window.location, "reload")
    .mockImplementation(() => undefined);
  const refused = refuseExecutableClones(document);
  const beforeAccept: OpenCookieChangeDetail[] = [];
  const hearBeforeAccept = (event: Event) => {
    beforeAccept.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  };
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, hearBeforeAccept);
  const script = document.createElement("script");
  script.dataset["ocConsentDurationMs"] = "60000";
  document.head.append(script);
  const started = startAutoBootstrap(document, script, {
    now: () => NOW,
    storage: (window as unknown as { localStorage: Storage }).localStorage,
  });
  await started.ready;
  await settle();
  document.removeEventListener(OPENCOOKIE_CHANGE_EVENT, hearBeforeAccept);
  const barBeforeAccept = document.querySelector(".oc-bar") !== null;
  const events: OpenCookieChangeDetail[] = [];
  document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
    events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
  });

  const result = await started.client.acceptAll();
  for (let turn = 0; turn < 5; turn += 1) await settle();

  const outcome = {
    codes:
      "diagnostics" in result
        ? (result.diagnostics ?? []).map(({ code }) => code)
        : [],
    outcome: result.outcome,
  };
  const permitted = started.client.getSnapshot().runtime.permittedPurposeIds;
  const executableClones = document.querySelectorAll(
    "script[data-oc-active-resource]",
  ).length;
  const reloads = reload.mock.calls.length;
  await started.destroyAndWait().catch(() => undefined);
  window.close();
  return {
    barBeforeAccept,
    beforeAccept,
    events,
    executableClones,
    outcome,
    permitted,
    refused,
    reloads,
  };
}

describe("a grant whose script cannot start", () => {
  it("is announced once through the CDN drop-in, with nothing revoked", async () => {
    const run = await acceptWithRefusedScript();

    // The premise: a first visit, with the bar open and nothing permitted.
    // The grant is stored, but the page refused its script.
    expect(run.beforeAccept).toEqual([
      { permitted: [], restored: true, revoked: [] },
    ]);
    expect(run.barBeforeAccept).toBe(true);
    expect(run.refused).toEqual(["tracker"]);
    expect(run.executableClones).toBe(0);
    expect(run.outcome).toEqual({
      codes: ["grant-reconcile-failed"],
      outcome: "degraded",
    });
    expect(run.permitted).toEqual(["analytics"]);

    // The page hears the grant once, with nothing revoked, and is not
    // reloaded.
    expect(run.events).toEqual([
      { permitted: ["analytics"], restored: false, revoked: [] },
    ]);
    expect(run.reloads).toBe(0);
  });
});
