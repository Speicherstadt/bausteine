import { expect, test } from "vitest";
import { adaptFrontMatter, firstHeading, redirectTarget } from "./front-matter.ts";

const adapt = (data: Record<string, unknown>, body = "") => adaptFrontMatter(data, { title: undefined, body });

test("weiterleitung ist ein anderer Name für redirect und nimmt die Seite aus der Suche", () => {
  expect(adapt({ weiterleitung: "neu.html#a" })).toMatchObject({ redirect: "neu.html#a", pagefind: false });
  expect(adapt({ redirect: "neu.html" })).toMatchObject({ redirect: "neu.html" });
  expect(adapt({ weiterleitung: "neu.html" })).not.toHaveProperty("weiterleitung");
});

test("search.exclude nimmt die Seite aus der Suche", () => {
  expect(adapt({ search: { exclude: true } })).toEqual({ pagefind: false });
  expect(adapt({ search: { exclude: false } })).toEqual({});
});

test("hide wie in MkDocs Material", () => {
  expect(adapt({ hide: ["toc"] })).toEqual({ tableOfContents: false });
  expect(adapt({ hide: ["navigation", "toc"] })).toEqual({ tableOfContents: false, hideNavigation: true });
});

test("ein template, das Starlight nicht kennt (MkDocs), fällt weg", () => {
  expect(adapt({ template: "home.html" })).toEqual({});
  expect(adapt({ template: "splash" })).toEqual({ template: "splash" });
});

test("der Titel kommt aus dem Front Matter, sonst aus der Seitenleiste, sonst aus der ersten H1", () => {
  const body = "Text\n\n# Aus der Überschrift\n";
  expect(adaptFrontMatter({ title: "Eigener" }, { title: "Menü", body })).toEqual({ title: "Eigener" });
  expect(adaptFrontMatter({}, { title: "Menü", body })).toEqual({ title: "Menü" });
  expect(adaptFrontMatter({}, { title: undefined, body })).toEqual({ title: "Aus der Überschrift" });
});

test("die erste H1 ohne Auszeichnung, nicht aus einem Codeblock", () => {
  expect(firstHeading('```sh\n# nur ein Kommentar\n```\n\n# Mit `code`, [Link](a.md), **fett** <span class="x">und mehr</span> { #anker }\n')).toBe(
    "Mit code, Link, fett und mehr",
  );
  expect(firstHeading("## Nur H2")).toBeUndefined();
});

test.each(["neu.html", "../neu.html#a", "/pfad", "https://example.org/x/"])("leitet auf %s weiter", (target) => {
  expect(redirectTarget.safeParse(target).success).toBe(true);
});

test.each(["javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "data:text/html,x", "java\tscript:alert(1)", ""])(
  "Angriff: %j ist kein Ziel",
  (target) => {
    expect(redirectTarget.safeParse(target).success).toBe(false);
  },
);

// Git checkt unter Windows gern mit CRLF aus; `#` ist im Front Matter ein Kommentar, keine Überschrift
test.each(["\n", "\r\n"])("die erste Überschrift steht hinter dem Front Matter (Zeilenende %j)", (end) => {
  const source = ["---", "# Kommentar", "description: x", "---", "", "# Titel"].join(end);
  expect(firstHeading(source)).toBe("Titel");
});
