import { afterEach, describe, expect, test, vi } from "vitest";
import { assertMoved, followMoved, movedTargets } from "./moved.ts";

const targets = movedTargets({ filter: "regeln", "urlaub-ändern": "regeln#abwesenheit" }, (page) => `/p/de/${page}.html`);

describe("umgezogene Abschnitte", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Öffnet die alte Seite mit diesem Anker und sagt, wohin es geht */
  const open = (hash: string) => {
    const replace = vi.fn();
    const listeners: (() => void)[] = [];
    const location = { hash, replace };
    vi.stubGlobal("location", location);
    vi.stubGlobal("addEventListener", (_: string, listener: () => void) => listeners.push(listener));
    followMoved(targets);
    const click = (next: string) => {
      location.hash = next;
      for (const listener of listeners) listener();
    };
    return { replace, click };
  };

  test("gleicher und neuer Anker", () => {
    expect(targets).toEqual({ filter: "/p/de/regeln.html#filter", "urlaub-ändern": "/p/de/regeln.html#abwesenheit" });
    expect(open("#urlaub-%C3%A4ndern").replace).toHaveBeenCalledWith("/p/de/regeln.html#abwesenheit");
  });

  test("auch beim Klick in der Seite, sonst bleibt sie", () => {
    const { replace, click } = open("");
    click("#anderes");
    expect(replace).not.toHaveBeenCalled();
    click("#filter");
    expect(replace).toHaveBeenCalledWith("/p/de/regeln.html#filter");
  });

  test.each(["#//example.org", "#constructor", "#__proto__", "#%E0%A4%A"])("Angriff: %s führt nirgendwohin", (hash) => {
    expect(open(hash).replace).not.toHaveBeenCalled();
  });

  test.each<[string, Record<string, Record<string, string>>]>([
    ["„weg“", { weg: { a: "neu" } }],
    ["„//example.org“", { alt: { a: "//example.org" } }],
    ["alt#a", { alt: { a: "alt" } }],
  ])("bricht den Build ab: %s", (message, moved) => {
    expect(() => assertMoved(moved, new Set(["alt", "neu"]))).toThrow(message);
  });
});
