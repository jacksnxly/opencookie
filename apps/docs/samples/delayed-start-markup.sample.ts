import { Window } from "happy-dom";
import { bootstrapOpenCookie } from "@opencookie-dev/vanilla";

// docs:consumer-path: snippets/delayed-tag-manager.html
// docs:display:start
export const delayedTagManager = String.raw`<script
  type="text/plain"
  data-src="https://tags.example.com/container.js"
  data-oc-resource="tag-manager"
  data-oc-category="analytics"
  data-oc-start="load interaction"
></script>`;
// docs:display:end

export async function run(): Promise<void> {
  const window = new Window({ url: "https://shop.example.test/" });
  await window.happyDOM.waitUntilComplete();
  // The page is still loading its images.
  Object.defineProperty(window.document, "readyState", {
    configurable: true,
    value: "interactive",
  });
  window.document.body.innerHTML = delayedTagManager;
  const document = window.document as unknown as Document;
  const started = bootstrapOpenCookie({ document });
  await started.ready;
  const running = () =>
    document.querySelector('[data-oc-active-resource="tag-manager"]') !== null;

  await started.client.acceptAll();
  if (running()) {
    throw new Error(
      "The tag manager must wait for the load or an interaction.",
    );
  }
  document.body.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      bubbles: true,
    }) as unknown as Event,
  );
  if (!running()) {
    throw new Error("The visitor's first interaction must start it.");
  }
  started.destroy();
  window.close();
}
