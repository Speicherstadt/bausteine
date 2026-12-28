/**
 * Der aktuelle Eintrag im Menü an der Seite ist zu sehen. Läuft als Inline-Skript (components/Sidebar.astro), deshalb
 * steht alles in der Funktion.
 */
export const revealCurrent = (pane: HTMLElement) => {
  const link = pane.querySelector<HTMLElement>('a[aria-current="page"]');
  // Am Handy ist das Menü erst offen zu messen
  if (!link || !pane.getClientRects().length) return;
  // Starlight merkt sich zugeklappte Gruppen über den Seitenwechsel
  for (let group = link.closest("details"); group; group = group.parentElement?.closest("details") ?? null) group.open = true;
  const view = pane.getBoundingClientRect();
  const item = link.getBoundingClientRect();
  // Oben 1,5rem und unten 3rem läuft die Leiste in einen Verlauf aus (styles/layout.css)
  if (item.top >= view.top + 24 && item.bottom <= view.bottom - 48) return;
  // Nur die Leiste: scrollIntoView rollte auch die Seite
  pane.scrollTop += (item.top + item.bottom - view.top - view.bottom) / 2;
};
