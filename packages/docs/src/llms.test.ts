import { expect, test } from "vitest";
import { llmsText, markdownPage } from "./llms.ts";

const page = (slug: string, title: string, description = "") => ({ slug, title, description, url: `https://example.org/${slug}.md` });
const pages = [
  page("index", "Start", "Selbst gehostet"),
  page("adr/suche", "Entscheidung: Suche", "PostgreSQL"),
  page("bank", "Bankabgleich", "Umsätze\n abrufen"),
];

test("llms.txt nach der Seitenleiste, der Rest unter Optional", () => {
  const nav = [["index", "Start"] as const, { label: "Bank", items: [{ label: "Tief", items: [["bank", "Abgleich"] as const, ["fehlt", "Fehlt"] as const] }] }];
  expect(llmsText({ title: "Beispiel", summary: "Selbst gehostet", intro: "Hinweis.", lang: "de", nav, pages })).toBe(
    "# Beispiel\n\n> Selbst gehostet\n\nHinweis.\n\n" +
      "## Einstieg\n\n- [Start](https://example.org/index.md): Selbst gehostet\n\n" +
      "## Bank\n\n- [Bankabgleich](https://example.org/bank.md): Umsätze abrufen\n\n" +
      "## Optional\n\n- [Entscheidung: Suche](https://example.org/adr/suche.md): PostgreSQL\n",
  );
});

test("jede Seite mit eigenem Front Matter vor der Quelle", () => {
  expect(markdownPage({ title: 'Bank "X"', description: "Umsätze\n abrufen", url: "https://example.org/bank.html", body: "\n\n# Bank\n\n---\n" })).toBe(
    '---\ntitle: "Bank \\"X\\""\ndescription: "Umsätze abrufen"\nurl: https://example.org/bank.html\n---\n\n# Bank\n\n---\n',
  );
});
