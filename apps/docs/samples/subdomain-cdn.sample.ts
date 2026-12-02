import { Window } from "happy-dom";

// docs:consumer-path: examples/shared-subdomain.html
// docs:display:start
export const sharedSubdomainSnippet = String.raw`<script defer data-oc-storage="cookie" data-oc-storage-key="site_consent" data-oc-cookie-domain="apps.example.com" data-oc-registrable-domain="example.com" integrity="sha384-U6LLmZKxZ/jnmququiRAOCTCSarQJqUTnK6XC0jYwYem4nHXDqAYopO3RreUU1jI" crossorigin="anonymous" src="https://cdn.jsdelivr.net/npm/@opencookie-dev/vanilla@0.5.0/dist/auto.iife.js"></script>`;
// docs:display:end

export function run(): void {
  const window = new Window({ url: "https://shop.apps.example.com/" });
  window.document.body.innerHTML = sharedSubdomainSnippet;
  const script = window.document.querySelector("script");
  const expected = {
    "data-oc-cookie-domain": "apps.example.com",
    "data-oc-registrable-domain": "example.com",
    "data-oc-storage": "cookie",
    "data-oc-storage-key": "site_consent",
    integrity:
      "sha384-U6LLmZKxZ/jnmququiRAOCTCSarQJqUTnK6XC0jYwYem4nHXDqAYopO3RreUU1jI",
    crossorigin: "anonymous",
  };
  for (const [attribute, value] of Object.entries(expected)) {
    if (script?.getAttribute(attribute) !== value) {
      throw new Error(`The shared-cookie sample has an invalid ${attribute}.`);
    }
  }
  window.close();
}
