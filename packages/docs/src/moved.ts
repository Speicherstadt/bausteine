/**
 * Umgezogene Abschnitte (Option `movedAnchors`): Geteilte Seiten behalten alte Links wie mail.html#filter am Leben. Die
 * alte Seite schickt sie weiter, nur an Ziele aus der Einstellung. Die Anker heißen in allen Sprachen gleich, deshalb gilt
 * ein Eintrag für jede.
 */

/** Seite (Datei ohne .md) → alter Anker → neue Seite, mit „#neu“, falls der Anker dort anders heißt */
export type MovedAnchors = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** Bricht den Build ab, wenn eine Seite nicht existiert oder ein Eintrag nirgendwohin führt */
export const assertMoved = (moved: MovedAnchors, pages: ReadonlySet<string>) => {
  for (const [page, anchors] of Object.entries(moved)) {
    for (const [anchor, to] of Object.entries(anchors)) {
      const [target = "", next = anchor] = to.split("#");
      const missing = [page, target].find((name) => !pages.has(name));
      if (missing !== undefined) throw new Error(`movedAnchors: Die Seite „${missing}“ gibt es nicht`);
      if (!anchor || !next || (target === page && next === anchor)) throw new Error(`movedAnchors: ${page}#${anchor} → „${to}“ geht nicht`);
    }
  }
};

/** Alter Anker → Adresse in der Sprache der Seite */
export const movedTargets = (anchors: Readonly<Record<string, string>>, pagePath: (page: string) => string) =>
  Object.fromEntries(
    Object.entries(anchors).map(([anchor, to]) => {
      const [page = "", next = anchor] = to.split("#");
      return [anchor, `${pagePath(page)}#${next}`];
    }),
  );

/**
 * Sofort beim Lesen der Seite und bei jedem Klick auf einen Anker darin. Steht so, wie sie ist, im <head>: Sie darf nichts
 * außer ihren Argumenten und dem Browser benutzen.
 */
export const followMoved = (targets: Readonly<Record<string, string>>) => {
  const go = () => {
    let anchor: string;
    try {
      // Umlaute stehen in der Adresse kodiert
      anchor = decodeURIComponent(location.hash.slice(1));
    } catch {
      return;
    }
    const to = Object.hasOwn(targets, anchor) ? targets[anchor] : undefined;
    if (!to) return;
    // Sagt der Weiterleitung einer umgezogenen Seite, dass hier schon ein Ziel gilt
    Object.assign(globalThis, { dtMoved: true });
    location.replace(to);
  };
  addEventListener("hashchange", go);
  go();
};
