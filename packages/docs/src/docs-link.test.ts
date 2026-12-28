import { describe, expect, test } from "vitest";
import { docsLabel, docsLink } from "./docs-link.ts";

const link = (href: string) => ({ type: "link" as const, href });
const sidebar = [link("/de/"), { type: "group" as const, entries: [link("/de/a.html"), link("/de/b.html")] }];
const on = (page: string | undefined, target?: false | string) => docsLink({ sidebar, target, home: "/de/", page });

describe("der Link „Doku“", () => {
  test("führt auf die erste Seite im Menü nach der Startseite, auch aus einer Gruppe", () => {
    expect(on("/de/")).toEqual({ href: "/de/a.html", current: undefined });
  });

  test("ist aktuell auf seiner Seite und in der übrigen Doku, nicht auf der 404-Seite", () => {
    expect(on("/de/a.html")?.current).toBe("page");
    expect(on("/de/b.html")?.current).toBe("true");
    expect(on(undefined)?.current).toBeUndefined();
  });

  test("lässt sich umlenken oder abschalten", () => {
    expect(on("/de/", "/de/b.html")?.href).toBe("/de/b.html");
    expect(on("/de/", false)).toBeUndefined();
  });

  test("fehlt, wenn das Menü nur die Startseite hat", () => {
    expect(docsLink({ sidebar: [link("/")], target: undefined, home: "/", page: "/" })).toBeUndefined();
  });

  test("heißt auf Deutsch „Doku“, sonst „Docs“", () => {
    expect([docsLabel("de"), docsLabel("en"), docsLabel("fr")]).toEqual(["Doku", "Docs", "Docs"]);
  });
});
