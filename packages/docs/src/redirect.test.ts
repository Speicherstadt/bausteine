import { expect, test } from "vitest";
import { redirect } from "./redirect.ts";

const html = (title: string, target: string) => redirect({ site: "https://example.org", title, target }).text();

test("schickt mit und ohne JavaScript weiter und behält den Anker", async () => {
  const page = await html("Neu", "/neu.html");
  expect(page).toContain('location.replace("/neu.html" + location.hash)');
  expect(page).toContain('content="0; url=/neu.html"');
  expect(page).toContain('<link rel="canonical" href="https://example.org/neu.html">');
});

test("unter einem Unterpfad stimmt canonical, ob das Ziel ihn nennt oder relativ ist", async () => {
  for (const target of ["/projekt/neu.html", "neu.html"]) {
    const page = await redirect({ site: "https://example.org/projekt/", title: "Neu", target }).text();
    expect(page).toContain('<link rel="canonical" href="https://example.org/projekt/neu.html">');
  }
});

test("ohne öffentliche Adresse ohne canonical", async () => {
  const page = await redirect({ site: "/doku", title: "Neu", target: "neu.html" }).text();
  expect(page).not.toContain("canonical");
  expect(page).toContain('location.replace("neu.html" + location.hash)');
});

test("Angriff: Titel und Ziel brechen nicht aus", async () => {
  const page = await html("</title><script>alert(1)</script>", '/"+alert(2)+"');
  expect(page).not.toContain("<script>alert(1)");
  expect(page).toContain(String.raw`location.replace("/\"+alert(2)+\"" + location.hash)`);
  expect(page).toContain("url=/&quot;+alert(2)+&quot;");
});
