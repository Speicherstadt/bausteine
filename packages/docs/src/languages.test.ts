import { expect, test } from "vitest";
import { createRoutes } from "./languages.ts";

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

test("lehnt Adressen und Kürzel ab, die nicht gehen", () => {
  const routes = (site: string, lang: string) => () => createRoutes({ site, languages: ["en", lang] });
  expect(routes("https://example.org/", "de")).toThrow("site");
  expect(routes("https://example.org/pfad", "de")).toThrow("site");
  expect(routes("https://example.org", "pt-BR")).toThrow("Region");
});
