/** Umgezogene Abschnitte (moved.ts) auf den gebauten Seiten: Das Ziel gibt es, der alte Anker ist wirklich weg. */
import { type LinkRules, type Page, target } from "./check-page.ts";

export const movedProblems = (pages: Map<string, Page>, rules: LinkRules) =>
  [...pages.values()].flatMap((page) =>
    Object.entries(page.moved).flatMap(([anchor, link]) => {
      const to = target(page.path, link, rules);
      const found = to && to.path !== undefined ? pages.get(to.path) : undefined;
      return [
        ...(page.ids.has(anchor) ? [`${page.path}: #${anchor} gilt als umgezogen, steht aber noch auf der Seite`] : []),
        ...(found?.ids.has(to?.anchor ?? "") ? [] : [`${page.path}: #${anchor} führt auf ${link}, das es nicht gibt`]),
      ];
    }),
  );
