import { expect, test } from "vitest";
import { createRoutes, siteOf } from "./languages.ts";

const { address, alternates, inEveryLanguage, pagePath, splitRoute } = createRoutes({ site: "https://example.org", languages: ["en", "de"] });

test("die erste Sprache liegt ohne Präfix, die zweite unter ihrem Kürzel", () => {
  expect(["", "mail", "de", "de/mail", "demo"].map(splitRoute)).toEqual([
    { page: "index", lang: "en" },
    { page: "mail", lang: "en" },
    { page: "index", lang: "de" },
    { page: "mail", lang: "de" },
    { page: "demo", lang: "en" },
  ]);
  expect(pagePath("index", "en")).toBe("/");
  expect(pagePath("index", "de")).toBe("/de/");
  expect(address("mail", "de")).toBe("https://example.org/de/mail.html");
  expect(inEveryLanguage("mail")).toEqual({ en: "/mail.html", de: "/de/mail.html" });
});

test("hreflang nennt nur Sprachen, in denen es die Seite gibt", () => {
  expect(alternates("mail", ["de"])).toEqual([
    ["en", "https://example.org/mail.html"],
    ["de", "https://example.org/de/mail.html"],
    ["x-default", "https://example.org/mail.html"],
  ]);
  expect(alternates("mail", []).map(([lang]) => lang)).toEqual(["en", "x-default"]);
});

test("mit einer Sprache gibt es keine Präfixe", () => {
  const routes = createRoutes({ site: "https://example.org", languages: ["de"] });
  expect(routes.splitRoute("de/mail")).toEqual({ page: "de/mail", lang: "de" });
  expect(routes.pagePath("mail", "de")).toBe("/mail.html");
});

test("unter einem Unterpfad tragen alle Adressen ihn, ein Schrägstrich am Ende ist egal", () => {
  const routes = createRoutes({ site: "https://speicherstadt.org/projekt/", languages: ["en", "de"] });
  expect(routes.pagePath("index", "en")).toBe("/projekt/");
  expect(routes.pagePath("mail", "de")).toBe("/projekt/de/mail.html");
  expect(routes.address("index", "de")).toBe("https://speicherstadt.org/projekt/de/");
  expect(routes.inEveryLanguage("mail")).toEqual({ en: "/projekt/mail.html", de: "/projekt/de/mail.html" });
});

test("zerlegt die Adresse in Ursprung und Unterpfad", () => {
  expect(siteOf("https://example.org/")).toEqual({ site: "https://example.org", origin: "https://example.org", base: "" });
  expect(siteOf("https://example.org/a/b/")).toEqual({ site: "https://example.org/a/b", origin: "https://example.org", base: "/a/b" });
});

test("ohne öffentliche Adresse nur der Unterpfad", () => {
  expect(siteOf("/doku/")).toEqual({ site: "/doku", origin: "", base: "/doku" });
  expect(siteOf("/")).toEqual({ site: "/", origin: "", base: "" });
  const routes = createRoutes({ site: "/doku", languages: ["de"] });
  expect([routes.address("a", "de"), routes.markdownAddress("a", "de")]).toEqual(["/doku/a.html", "/doku/a.md"]);
});

test.each([
  "",
  "//example.org",
  "/a/..",
  "/a b",
  "example.org",
  "ftp://example.org",
  "https://example.org/a?x=1",
  "https://example.org/a#x",
  "https://name:wort@example.org",
  "https://example.org//a",
])("lehnt die Adresse %s ab", (site) => {
  expect(() => siteOf(site)).toThrow("site");
});

test.each(['https://example.org/"><script>', "https://example.org/a/../..", "https://example.org/a/%2e%2e", "https://example.org/a b"])(
  "Angriff: %s kommt nicht als Unterpfad in Seiten und Dateipfade",
  (site) => {
    expect(() => siteOf(site)).toThrow("site");
  },
);

test("lehnt Kürzel mit Region ab", () => {
  expect(() => createRoutes({ site: "https://example.org", languages: ["en", "pt-BR"] })).toThrow("Region");
});
