import { expect, test } from "vitest";
import { markdownRests } from "./check-text.ts";

test.each([
  "<p>[!NOTE]\nText</p>",
  '<p>=== "Docker"</p>',
  "<p>!!! note</p>",
  "<p>??? question &quot;Wie?&quot;</p>",
  "<p>Ja :material-check: genau</p>",
  "<td>:octicons-x-16:</td>",
  "<p>Absatz\n- Punkt</p>",
  '<p class="a">Absatz\n  2. Punkt</p>',
])("meldet Markdown, das als Text stehen blieb: %s", (html) => {
  expect(markdownRests(html)).toHaveLength(1);
});

test("als Code darf es stehen, und eine Zahl am Anfang des Absatzes auch", () => {
  const html =
    '<p>Mit <code>> [!NOTE]</code> und <code>:material-check:</code></p><pre><p>[!TIP]\n- x</p></pre><p>1. Januar - ein Tag</p><script>"<p>=== "</script>';
  expect(markdownRests(html)).toEqual([]);
});

test("Code am Zeilenanfang, danach ein Plus, ist keine Liste", () => {
  expect(markdownRests("<p>die App schreibt\n<code>sequence</code> + 1 in den Termin</p>")).toEqual([]);
});
