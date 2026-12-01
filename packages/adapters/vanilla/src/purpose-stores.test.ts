import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { bootstrapOpenCookie, createBlockedScriptController } from "./index.js";
import { parseDeclaredStores } from "./storage-cleanup.js";

// A vendor the site starts from its own code, such as an analytics library
// installed from npm, has no inert element to carry data-oc-stores. The site
// declares what it writes per purpose instead, and OpenCookie deletes it
// whenever that purpose is not permitted.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const DECISION_KEY = "opencookie.consent";
const POSTHOG_STORES = {
  analytics: ["cookie:ph_*_posthog", "local:ph_*_posthog"],
};

interface JarCookie {
  readonly domain: string;
  readonly hostOnly: boolean;
  readonly name: string;
  readonly path: string;
}

// happy-dom's own jar keeps an emptied cookie on Max-Age=0 and lets a
// host-only write delete a Domain cookie, so it cannot show what a browser
// keeps. This jar keeps each cookie's name, domain, host-only flag and path.
// A name in `stuck` ignores every write, like a cookie script cannot reach.
function installCookieJar(
  window: Window,
  initial: readonly string[],
  stuck: readonly string[] = [],
) {
  const url = new URL(window.location.href);
  const jar: JarCookie[] = [];
  const attribute = (attributes: readonly string[], key: string) =>
    attributes
      .find((part) => part.toLowerCase().startsWith(`${key.toLowerCase()}=`))
      ?.slice(key.length + 1);
  const write = (source: string) => {
    const [pair = "", ...attributes] = source
      .split(";")
      .map((part) => part.trim());
    const name = pair.split("=")[0] ?? "";
    const domain = attribute(attributes, "Domain");
    if (
      domain !== undefined &&
      url.hostname !== domain &&
      !url.hostname.endsWith(`.${domain}`)
    ) {
      return;
    }
    const cookie: JarCookie = {
      domain: domain ?? url.hostname,
      hostOnly: domain === undefined,
      name,
      path: attribute(attributes, "Path") ?? "/",
    };
    const index = jar.findIndex(
      (existing) =>
        existing.name === cookie.name &&
        existing.domain === cookie.domain &&
        existing.hostOnly === cookie.hostOnly &&
        existing.path === cookie.path,
    );
    if (index >= 0) jar.splice(index, 1);
    if (attribute(attributes, "Max-Age") !== "0") jar.push(cookie);
  };
  for (const cookie of initial) write(cookie);
  const visible = (cookie: JarCookie) =>
    (cookie.hostOnly
      ? url.hostname === cookie.domain
      : url.hostname === cookie.domain ||
        url.hostname.endsWith(`.${cookie.domain}`)) &&
    (cookie.path === "/" ||
      url.pathname === cookie.path ||
      url.pathname.startsWith(`${cookie.path}/`));
  Object.defineProperty(window.document, "cookie", {
    configurable: true,
    get: () =>
      jar
        .filter(visible)
        .map((cookie) => `${cookie.name}=1`)
        .join("; "),
    set: (source: string) => {
      const name = source.split("=")[0]?.trim() ?? "";
      if (!stuck.includes(name)) write(source);
    },
  });
  return {
    names: () => jar.map((cookie) => cookie.name).sort(),
    write,
  };
}

function page(url = "https://app.example.test/settings/privacy") {
  const window = new Window({ url });
  window.document.body.innerHTML = "<main></main>";
  return { document: window.document as unknown as Document, window };
}

// The decision a first page stored, as a later page load finds it.
async function storedDecision(
  decide: (
    client: ReturnType<typeof bootstrapOpenCookie>["client"],
  ) => Promise<unknown>,
) {
  const first = page();
  const started = bootstrapOpenCookie({ document: first.document });
  await started.ready;
  await decide(started.client);
  await settle();
  const stored = first.window.localStorage.getItem(DECISION_KEY);
  started.destroy();
  first.window.close();
  if (stored === null) throw new Error("The first page stored no decision.");
  return stored;
}

describe("storage declared for a purpose", () => {
  it("is deleted on a first visit, on the host and its parent domains", async () => {
    const { document, window } = page();
    const jar = installCookieJar(window, [
      "ph_phc1_posthog=1; Path=/",
      "ph_phc1_posthog=1; Domain=example.test; Path=/",
      "ph_phc1_posthog_keep=1; Path=/",
      "unrelated=1; Path=/",
    ]);
    window.localStorage.setItem("ph_phc1_posthog", "{}");
    window.localStorage.setItem("ph_other", "{}");

    const started = bootstrapOpenCookie({
      document,
      purposeStores: POSTHOG_STORES,
    });
    await started.ready;
    await settle();

    expect(jar.names()).toEqual(["ph_phc1_posthog_keep", "unrelated"]);
    expect(window.localStorage.getItem("ph_phc1_posthog")).toBeNull();
    expect(window.localStorage.getItem("ph_other")).toBe("{}");
    started.destroy();
    window.close();
  });

  it("stays while the purpose is permitted and is deleted on withdrawal", async () => {
    const { document, window } = page();
    const jar = installCookieJar(window, []);
    const started = bootstrapOpenCookie({
      document,
      purposeStores: POSTHOG_STORES,
    });
    await started.ready;
    await started.client.acceptAll();
    await settle();
    // The vendor starts once analytics is permitted and writes its storage.
    jar.write("ph_phc1_posthog=1; Domain=example.test; Path=/");
    window.localStorage.setItem("ph_phc1_posthog", "{}");
    await settle();
    expect(jar.names()).toEqual(["ph_phc1_posthog"]);

    await started.client.withdrawConsent();
    await settle();

    expect(jar.names()).toEqual([]);
    expect(window.localStorage.getItem("ph_phc1_posthog")).toBeNull();
    started.destroy();
    window.close();
  });

  it("is deleted when the visitor saves a narrower choice", async () => {
    const { document, window } = page();
    const jar = installCookieJar(window, []);
    const started = bootstrapOpenCookie({
      document,
      purposeStores: POSTHOG_STORES,
    });
    await started.ready;
    await started.client.acceptAll();
    await settle();
    jar.write("ph_phc1_posthog=1; Path=/");
    await settle();

    await started.client.savePreferences([]);
    await settle();

    expect(jar.names()).toEqual([]);
    started.destroy();
    window.close();
  });

  it("is gone when the change event reports the revocation", async () => {
    const { document, window } = page();
    const jar = installCookieJar(window, []);
    const atRevocation: string[][] = [];
    document.addEventListener("opencookie:change", (event) => {
      const { revoked } = (event as CustomEvent<{ revoked: string[] }>).detail;
      if (revoked.includes("analytics")) atRevocation.push(jar.names());
    });
    const started = bootstrapOpenCookie({
      document,
      purposeStores: POSTHOG_STORES,
    });
    await started.ready;
    await started.client.acceptAll();
    await settle();
    jar.write("ph_phc1_posthog=1; Path=/");

    await started.client.withdrawConsent();
    await settle();

    expect(atRevocation).toEqual([[]]);
    started.destroy();
    window.close();
  });

  it("is deleted on a later load, on another subdomain, that restores a denial", async () => {
    const stored = await storedDecision((client) => client.rejectAll());
    const { document, window } = page("https://www.example.test/");
    window.localStorage.setItem(DECISION_KEY, stored);
    const jar = installCookieJar(window, [
      "ph_phc1_posthog=1; Domain=example.test; Path=/",
    ]);

    const started = bootstrapOpenCookie({
      document,
      purposeStores: POSTHOG_STORES,
    });
    await started.ready;
    await settle();

    expect(jar.names()).toEqual([]);
    started.destroy();
    window.close();
  });

  it("is kept on a later load that restores a grant", async () => {
    const stored = await storedDecision((client) => client.acceptAll());
    const { document, window } = page("https://www.example.test/");
    window.localStorage.setItem(DECISION_KEY, stored);
    const jar = installCookieJar(window, [
      "ph_phc1_posthog=1; Domain=example.test; Path=/",
    ]);
    window.localStorage.setItem("ph_phc1_posthog", "{}");

    const started = bootstrapOpenCookie({
      document,
      purposeStores: POSTHOG_STORES,
    });
    await started.ready;
    await settle();

    expect(jar.names()).toEqual(["ph_phc1_posthog"]);
    expect(window.localStorage.getItem("ph_phc1_posthog")).toBe("{}");
    started.destroy();
    window.close();
  });

  it("reports a declared cookie it could not delete and still announces the choice", async () => {
    const { document, window } = page();
    const jar = installCookieJar(
      window,
      ["ph_phc1_posthog=1; Path=/"],
      ["ph_phc1_posthog"],
    );
    const errors: unknown[] = [];
    const announced: string[][] = [];
    document.addEventListener("opencookie:change", (event) => {
      announced.push([
        ...(event as CustomEvent<{ permitted: string[] }>).detail.permitted,
      ]);
    });

    const started = bootstrapOpenCookie({
      document,
      onError: (error) => {
        errors.push(error);
      },
      purposeStores: { analytics: ["cookie:ph_*_posthog"] },
    });
    await started.ready;
    await settle();

    expect(jar.names()).toEqual(["ph_phc1_posthog"]);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("ph_phc1_posthog");
    expect(announced).toEqual([[]]);
    started.destroy();
    window.close();
  });

  it.each([
    [{ advertising: ["cookie:_fbp"] }],
    [{ analytics: [] }],
    [{ analytics: ["cookie:*"] }],
    [{ analytics: ["cookie:*_posthog"] }],
    [{ analytics: ["analytics=cookie:_ga"] }],
    [{ analytics: ["idb:x"] }],
  ])("refuses %j before anything mounts", (purposeStores) => {
    const { document, window } = page();

    expect(() => bootstrapOpenCookie({ document, purposeStores })).toThrow(
      /^purposeStores/u,
    );
    expect(document.querySelector(".oc-root")).toBeNull();
    window.close();
  });
});

describe("a * after the first character", () => {
  it("matches any run of characters within the whole name, in data-oc-stores too", async () => {
    const window = new Window({ url: "https://app.example.test/" });
    window.document.body.innerHTML = [
      '<script type="text/plain" data-src="/t.js" data-oc-resource="tracker"',
      ' data-oc-category="analytics" data-oc-stores="local:ph_*_posthog"></script>',
    ].join("");
    window.localStorage.setItem("ph_phc1_posthog", "{}");
    window.localStorage.setItem("ph__posthog", "{}");
    window.localStorage.setItem("ph_phc1_posthog_x", "{}");
    window.localStorage.setItem("xph_phc1_posthog", "{}");

    await createBlockedScriptController({
      document: window.document as unknown as Document,
      resourceId: "tracker",
    }).cleanup();

    expect(window.localStorage.getItem("ph_phc1_posthog")).toBeNull();
    expect(window.localStorage.getItem("ph__posthog")).toBeNull();
    expect(window.localStorage.getItem("ph_phc1_posthog_x")).toBe("{}");
    expect(window.localStorage.getItem("xph_phc1_posthog")).toBe("{}");
    window.close();
  });

  it.each(["cookie:*", "cookie:*a", "local:**", "cookie:"])(
    "still refuses %s, which has no leading character",
    (token) => {
      expect(() => parseDeclaredStores(token)).toThrow(/data-oc-stores/u);
    },
  );
});
