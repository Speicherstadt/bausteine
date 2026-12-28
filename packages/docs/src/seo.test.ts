import { describe, expect, test } from "vitest";
import { breadcrumbs, type Entry } from "./seo.ts";

const link = (label: string, href: string, current: string): Entry => ({ type: "link", label, href, isCurrent: href === current });

const menu = (current: string): Entry[] => [
  link("Start", "/p/", current),
  link("Übersicht", "/p/overview.html", current),
  {
    type: "group",
    label: "Installation",
    entries: [
      link("Anleitung", "/p/installation.html", current),
      { type: "group", label: "Plattformen", entries: [link("Synology", "/p/synology.html", current), link("Unraid", "/p/unraid.html", current)] },
    ],
  },
];

const list = (current: string) => breadcrumbs({ sidebar: menu(current), origin: "https://example.org", home: { name: "Name", url: "https://example.org/p/" } });
const crumbs = (current: string) => list(current)?.itemListElement.map(({ position, name, item }) => [position, name, item]);

describe("BreadcrumbList aus dem Menü", () => {
  test("nennt Startseite, Gruppen mit ihrer ersten Seite und die Seite", () => {
    expect(crumbs("/p/unraid.html")).toEqual([
      [1, "Name", "https://example.org/p/"],
      [2, "Installation", "https://example.org/p/installation.html"],
      [3, "Plattformen", "https://example.org/p/synology.html"],
      [4, "Unraid", "https://example.org/p/unraid.html"],
    ]);
  });

  test("lässt eine Gruppe weg, deren erste Seite die Seite selbst ist", () => {
    expect(crumbs("/p/synology.html")?.map(([, name]) => name)).toEqual(["Name", "Installation", "Synology"]);
  });

  test.each(["/p/", "/p/overview.html", "/p/installation.html", "/p/fehlt.html"])("fehlt ohne Ebene: %s", (current) => {
    expect(list(current)).toBeUndefined();
  });
});
