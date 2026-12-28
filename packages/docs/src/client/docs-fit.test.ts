import { describe, expect, test } from "vitest";
import { fitDocsLink } from "./docs-fit.ts";

/** Gerade so viel DOM, wie die Funktion braucht: Die Zeile ist 320 breit, ihr Inhalt `content` */
const header = (content: number) => {
  const classes = new Set<string>();
  const row = { clientWidth: 320, scrollWidth: content };
  const title = { style: { flexShrink: "" }, parentElement: row };
  const root = {
    querySelector: () => title,
    classList: {
      add: (name: string) => classes.add(name),
      toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
    },
  };
  fitDocsLink(root as unknown as HTMLElement);
  return { classes: [...classes], shrink: title.style.flexShrink };
};

describe("der Link „Doku“ am Handy", () => {
  test("steht im Kopf, wenn die Zeile reicht", () => {
    expect(header(320)).toEqual({ classes: ["dt-docs-fits"], shrink: "" });
  });

  test("sonst oben im Menü", () => {
    expect(header(321)).toEqual({ classes: [], shrink: "" });
  });
});
