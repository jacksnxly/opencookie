import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { startAutoBootstrapInTurns } from "./auto-bootstrap.js";

// Google counts a consent type that was never set as granted. So when the
// drop-in refuses its Google setup, it first sends the all-denied default
// through the page's gtag, then refuses to start with the same error as
// before. Here gtag pushes each call onto window.dataLayer, as Google's
// snippet does. When core refuses the setup, core sends the default and the
// drop-in sends no second one. Without gtag there is nothing to call, so
// nothing is sent.

function idGenerator(): (kind: "record" | "transition") => string {
  let sequence = 0;
  return (kind) => `${kind}-${String(++sequence)}`;
}

const DEFAULT = [
  "consent",
  "default",
  {
    ad_personalization: "denied",
    ad_storage: "denied",
    ad_user_data: "denied",
    analytics_storage: "denied",
  },
];
const MODE_ERROR = new TypeError(
  'data-oc-google-consent-mode must be either "basic" or "advanced".',
);

function snippetPage(
  attributes: Readonly<Record<string, string>>,
  gtag: "snippet" | "throws" | "missing" = "snippet",
) {
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  const resource = document.createElement("script");
  resource.type = "text/plain";
  resource.dataset["ocCategory"] = "advertising";
  resource.dataset["ocResource"] = "ads";
  resource.dataset["src"] = "https://tracker.example.test/ads.js";
  const script = document.createElement("script");
  script.dataset["ocPurposeId"] = "advertising";
  script.dataset["ocPurposeLabel"] = "Advertising";
  script.dataset["ocPurposeDescription"] =
    "Understand which advertisements were useful.";
  for (const [name, value] of Object.entries(attributes)) {
    script.setAttribute(name, value);
  }
  document.head.append(resource, script);
  const dataLayer: unknown[][] = [];
  if (gtag === "snippet") {
    Object.assign(window, {
      dataLayer,
      gtag: (...call: unknown[]): void => {
        dataLayer.push(call);
      },
    });
  } else if (gtag === "throws") {
    Object.assign(window, {
      dataLayer,
      gtag: (): void => {
        throw new Error("gtag is broken");
      },
    });
  } else {
    Object.assign(window, { dataLayer });
  }
  const runtime = {
    idGenerator: idGenerator(),
    now: () => 1_700_000_000_000,
    storage: window.localStorage,
  };
  return { dataLayer, document, runtime, script, window };
}

async function refuse(
  page: ReturnType<typeof snippetPage>,
  error: Error,
): Promise<void> {
  let starting: ReturnType<typeof startAutoBootstrapInTurns> | undefined;
  try {
    expect(() => {
      const launched = startAutoBootstrapInTurns(
        page.document,
        page.script,
        page.runtime,
      );
      starting = launched;
      return launched;
    }).toThrow(error);
  } finally {
    if (starting !== undefined) {
      await starting.then(
        (started) => {
          started.destroy();
        },
        () => undefined,
      );
    }
  }
}

const REFUSALS = [
  [
    "a resource mapping without a mode",
    { "data-oc-google-ad-storage-resource": "ads" },
    new TypeError(
      "Google resource mappings require data-oc-google-consent-mode.",
    ),
  ],
  [
    "ads data redaction without a mode",
    { "data-oc-google-ads-data-redaction": "true" },
    new TypeError(
      "Google ads data redaction requires data-oc-google-consent-mode.",
    ),
  ],
  [
    "a mode other than basic or advanced",
    { "data-oc-google-consent-mode": "advance" },
    MODE_ERROR,
  ],
  [
    "a mapping that core refuses",
    {
      "data-oc-google-consent-mode": "advanced",
      "data-oc-google-ad-storage-resource": "ads​",
    },
    new TypeError("Invalid auto consent runtime options."),
  ],
  [
    "an ads data redaction value other than true or false",
    {
      "data-oc-google-consent-mode": "advanced",
      "data-oc-google-ads-data-redaction": "yes",
    },
    new TypeError(
      'data-oc-google-ads-data-redaction must be either "true" or "false".',
    ),
  ],
] as const;

describe("a refused Google setup on the drop-in", () => {
  it.each(REFUSALS)(
    "sends the denied default once, then refuses %s",
    async (_label, attributes, error) => {
      const page = snippetPage(attributes);
      try {
        await refuse(page, error);
        expect(page.dataLayer).toEqual([DEFAULT]);
        expect(
          page.document.querySelectorAll("[data-oc-active-resource]"),
        ).toHaveLength(0);
      } finally {
        page.window.close();
      }
    },
  );

  it("sends nothing when a mode is set but gtag is missing", async () => {
    const page = snippetPage(
      { "data-oc-google-consent-mode": "advanced" },
      "missing",
    );
    try {
      await refuse(
        page,
        new TypeError(
          "Google Consent Mode requires a gtag command function before OpenCookie starts.",
        ),
      );
      expect(page.dataLayer).toEqual([]);
    } finally {
      page.window.close();
    }
  });

  it("throws the refusal's own error when gtag throws on the default", async () => {
    const page = snippetPage(
      { "data-oc-google-consent-mode": "advance" },
      "throws",
    );
    try {
      await refuse(page, MODE_ERROR);
    } finally {
      page.window.close();
    }
  });

  it("frees the page, so a corrected drop-in starts after the refusal", async () => {
    const page = snippetPage({
      "data-oc-google-ad-storage-resource": "ads",
      "data-oc-google-consent-mode": "advance",
    });
    try {
      await refuse(page, MODE_ERROR);
      page.script.setAttribute("data-oc-google-consent-mode", "advanced");
      const started = await startAutoBootstrapInTurns(
        page.document,
        page.script,
        page.runtime,
      );
      await started.ready;
      expect(page.dataLayer).toEqual([DEFAULT, DEFAULT]);
      started.destroy();
    } finally {
      page.window.close();
    }
  });
});
