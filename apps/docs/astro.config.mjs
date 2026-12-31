import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { unified } from "@astrojs/markdown-remark";
import { guideMarkup } from "./guide-markup.mjs";

export default defineConfig({
  site: "https://docs.opencookie.dev",
  markdown: { processor: unified({ rehypePlugins: [guideMarkup] }) },
  integrations: [
    starlight({
      disable404Route: true,
      title: "OpenCookie",
      description:
        "A self-hosted, typed consent runtime with explicit enforcement.",
      favicon: "/favicon.svg",
      components: {
        Footer: "./src/components/Footer.astro",
        Head: "./src/components/Head.astro",
        Header: "./src/components/Header.astro",
        MarkdownContent: "./src/components/MarkdownContent.astro",
        PageFrame: "./src/components/PageFrame.astro",
        PageTitle: "./src/components/PageTitle.astro",
        Search: "./src/components/Search.astro",
        Sidebar: "./src/components/Sidebar.astro",
        ThemeProvider: "./src/components/ThemeProvider.astro",
      },
      customCss: [
        "./src/styles/tokens.css",
        "./src/styles/fonts.css",
        "./src/styles/frame.css",
        "./src/styles/opencookie.css",
      ],
      sidebar: [
        { label: "Start", link: "/" },
        {
          label: "Quick starts",
          items: [
            { label: "Install OpenCookie", slug: "getting-started" },
            {
              label: "Plain HTML and self-hosting",
              slug: "getting-started/plain-html",
            },
            { label: "React and Vite", slug: "getting-started/react-vite" },
            { label: "Vue and Vite", slug: "getting-started/vue-vite" },
            { label: "SvelteKit", slug: "getting-started/sveltekit" },
            { label: "Next App Router", slug: "getting-started/next-app" },
            { label: "Next Pages Router", slug: "getting-started/next-pages" },
            {
              label: "Next 15 App Router",
              slug: "getting-started/next-15-app",
            },
            { label: "Nuxt", slug: "getting-started/nuxt" },
            { label: "Astro", slug: "getting-started/astro" },
          ],
        },
        {
          label: "Recipes",
          items: [
            {
              label: "Block before consent",
              slug: "recipes/pre-consent-blocking",
            },
            { label: "Strict CSP and nonce", slug: "recipes/csp-nonce" },
            {
              label: "Expiry and withdrawal",
              slug: "recipes/decision-lifecycle",
            },
            {
              label: "SSR, hydration, and CLS",
              slug: "recipes/ssr-hydration-cls",
            },
            {
              label: "Read the decision on the server",
              slug: "recipes/server-side-consent",
            },
            { label: "Policy versions", slug: "recipes/policy-versioning" },
            { label: "GPC and Consent Mode", slug: "recipes/signals" },
            { label: "Region profiles", slug: "recipes/region-profiles" },
            { label: "Iframe blocking", slug: "recipes/iframe-blocking" },
            { label: "Subdomain scope", slug: "recipes/subdomain-scope" },
            {
              label: "Plain HTML without a build",
              slug: "recipes/no-build-modules",
            },
            { label: "Testing consent", slug: "recipes/testing" },
            {
              label: "A11y, i18n, and themes",
              slug: "recipes/a11y-i18n-theming",
            },
          ],
        },
        {
          label: "Operating",
          items: [
            { label: "Run a site", slug: "operating/run-a-site" },
            {
              label: "The operator console",
              slug: "operating/operator-console",
            },
          ],
        },
        { label: "Local playground", slug: "playground" },
        {
          label: "Reference",
          items: [
            { label: "API index", slug: "reference/api" },
            { label: "Command line", slug: "reference/cli" },
            { label: "Support policy", slug: "reference/support" },
          ],
        },
      ],
      credits: false,
    }),
  ],
});
