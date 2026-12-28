import { expect, test } from "vitest";
import { type Nav, sidebar, titles } from "./nav.ts";

const nav: Nav = [
  ["index", "Start", "Start"],
  { label: ["Features", "Funktionen"], items: [["mail", "Mail", "Post"], { label: "Setup", collapsed: true, items: [["vps", "VPS"]] }] },
];

test("die Seitenleiste trägt die Namen je Sprache", () => {
  expect(sidebar(nav, ["en", "de"])).toEqual([
    { slug: "index", label: "Start", translations: { de: "Start" } },
    {
      label: "Features",
      translations: { de: "Funktionen" },
      collapsed: false,
      items: [
        { slug: "mail", label: "Mail", translations: { de: "Post" } },
        { label: "Setup", translations: {}, collapsed: true, items: [{ slug: "vps", label: "VPS", translations: {} }] },
      ],
    },
  ]);
});

test("Titel kommen auch aus verschachtelten Gruppen", () => {
  expect([...titles(nav)]).toEqual([
    ["index", "Start"],
    ["mail", "Mail"],
    ["vps", "VPS"],
  ]);
});
