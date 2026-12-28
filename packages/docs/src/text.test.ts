import { expect, test } from "vitest";
import { structured } from "./text.ts";

test("das Vorschaubild gehört zu einer einzelnen Angabe, nicht neben @graph", () => {
  expect(structured({ "@type": "WebSite" }, "https://example.org/a.png")).toEqual({ "@type": "WebSite", image: "https://example.org/a.png" });
  const graph = { "@context": "https://schema.org", "@graph": [{ "@type": "WebSite" }] };
  expect(structured(graph, "https://example.org/a.png")).toEqual(graph);
});
