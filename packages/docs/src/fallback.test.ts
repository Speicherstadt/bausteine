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
