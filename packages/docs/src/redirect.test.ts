import { expect, test } from "vitest";
import { redirect } from "./redirect.ts";

const html = (title: string, target: string) => redirect({ site: "https://example.org", title, target }).text();

test("schickt mit und ohne JavaScript weiter und behält den Anker", async () => {
  const page = await html("Neu", "/neu.html");
  expect(page).toContain('location.replace("/neu.html" + location.hash)');
  expect(page).toContain('content="0; url=/neu.html"');
  expect(page).toContain('<link rel="canonical" href="https://example.org/neu.html">');
});

test("Angriff: Titel und Ziel brechen nicht aus", async () => {
  const page = await html("</title><script>alert(1)</script>", '/"+alert(2)+"');
  expect(page).not.toContain("<script>alert(1)");
  expect(page).toContain(String.raw`location.replace("/\"+alert(2)+\"" + location.hash)`);
  expect(page).toContain("url=/&quot;+alert(2)+&quot;");
});
