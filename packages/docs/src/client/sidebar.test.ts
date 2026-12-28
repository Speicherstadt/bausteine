import { describe, expect, test, vi } from "vitest";
import { revealCurrent } from "./sidebar.ts";

type Box = { top: number; bottom: number };

/** Ein Menü von 100 bis 900, der aktuelle Eintrag an `top` */
const menu = (top: number, { open = true, shown = true } = {}) => {
  const group = { open, parentElement: null };
  const pane = { scrollTop: 50, getBoundingClientRect: (): Box => ({ top: 100, bottom: 900 }), getClientRects: () => (shown ? [1] : []) };
  const link = {
    closest: () => group,
    getBoundingClientRect: (): Box => ({ top, bottom: top + 30 }),
    scrollIntoView: vi.fn(),
  };
  Object.assign(pane, { querySelector: () => link });
  return { pane: pane as unknown as HTMLElement, group, link };
};

describe("der aktuelle Eintrag im Menü", () => {
  test("weit unten: nur die Leiste rollt, bis er in ihrer Mitte steht", () => {
    const { pane, link } = menu(2000);
    revealCurrent(pane);
    expect(pane.scrollTop).toBe(50 + 2000 - (100 + 400 - 15));
    expect(link.scrollIntoView).not.toHaveBeenCalled();
  });

  test("sichtbar: die gemerkte Position bleibt", () => {
    const { pane } = menu(500);
    revealCurrent(pane);
    expect(pane.scrollTop).toBe(50);
  });

  test("im Verlauf am Rand gilt er nicht als sichtbar", () => {
    const { pane } = menu(880);
    revealCurrent(pane);
    expect(pane.scrollTop).toBeGreaterThan(50);
  });

  test("eine zugeklappte Gruppe um ihn geht auf", () => {
    const { pane, group } = menu(500, { open: false });
    revealCurrent(pane);
    expect(group.open).toBe(true);
  });

  test("ein Menü, das nicht zu sehen ist, bleibt", () => {
    const { pane } = menu(2000, { shown: false });
    revealCurrent(pane);
    expect(pane.scrollTop).toBe(50);
  });
});
