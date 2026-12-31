import type { BootstrapOpenCookieOptions } from "@opencookie-dev/vanilla";

export const storageKey = "opencookie.start-page";

export const demonstrations = {
  video: {
    file: "player.js",
    name: "Video",
    preference: "Videos",
    description: "Draw a short film on this page.",
  },
  map: {
    file: "map.js",
    name: "Map",
    preference: "Maps",
    description: "Draw a street map on this page.",
  },
  statistics: {
    file: "analytics.js",
    name: "Statistics",
    preference: "Statistics",
    description: "Draw a chart for this visit.",
  },
  marketing: {
    file: "ads.js",
    name: "Ads",
    preference: "Marketing",
    description: "Draw an example ad on this page.",
  },
} as const;

export type Demonstration = keyof typeof demonstrations;

export const options = {
  storageKey,
  copy: {
    title: "Wake these up?",
    description:
      "A video, a map, statistics and an ad only load with your permission. You can change your mind at any time.",
    dismiss: "Close",
    eyebrow: "Privacy choices",
  },
  links: [{ href: "#privacy", label: "Privacy notice" }],
  policyDefinition: {
    categories: [{ id: "optional", purposeIds: Object.keys(demonstrations) }],
    dataCategories: [{ id: "use" }],
    operations: [{ id: "draw" }],
    providers: [{ id: "site" }],
    recipients: [{ id: "site" }],
    retentions: [{ id: "page-view" }],
    purposes: Object.entries(demonstrations).map(([id, demo]) => ({
      id,
      label: demo.preference,
      disclosure: demo.description,
      dataCategoryIds: ["use"],
      operationIds: ["draw"],
      providerIds: ["site"],
      recipientIds: ["site"],
      retentionIds: ["page-view"],
    })),
  },
} satisfies BootstrapOpenCookieOptions;
