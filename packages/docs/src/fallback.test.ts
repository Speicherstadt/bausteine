import { expect, test } from "vitest";
import { fromFallback } from "./fallback.ts";

test("relativ Eingebundenes liegt eine Ebene höher, alles andere bleibt", async () => {
  const html = await fromFallback(
    '<script src="assets/a.js"></script><link rel="stylesheet" href="assets/a.css"><video poster="p.png" src="/v.mp4"></video>' +
      '<source srcset="a.webp, b.webp 2x"><img src="https://example.org/x.png"><a href="mail.html">x</a>',
  );
  expect(html).toBe(
    '<script src="../assets/a.js"></script><link rel="stylesheet" href="../assets/a.css"><video poster="../p.png" src="/v.mp4"></video>' +
      '<source srcset="../a.webp, ../b.webp 2x"><img src="https://example.org/x.png"><a href="mail.html">x</a>',
  );
});

test("Links auf Dateien liegen eine Ebene höher, Links auf Seiten bleiben in der Sprache", async () => {
  const after = async (href: string) => (await fromFallback(`<a href="${href}">x</a>`)).slice(9, -7);
  expect(await after("assets/ablauf.json")).toBe("../assets/ablauf.json");
  expect(await after("assets/v1.2/liste.pdf?a=1#seite-2")).toBe("../assets/v1.2/liste.pdf?a=1#seite-2");
  for (const href of ["mail.html", "mail.html#ordner", "mail", "./", "#oben", "?q=a.pdf", "/a.pdf", "https://example.org/a.pdf", "mailto:info@example.org"])
    expect(await after(href)).toBe(href);
});
