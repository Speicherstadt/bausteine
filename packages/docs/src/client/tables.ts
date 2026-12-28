/**
 * Breite Tabellen scrollen seitlich; damit das auch mit der Tastatur geht, bekommen sie den Fokus,
 * mit der Überschrift davor als Namen. Nur solange sie wirklich breiter sind, sonst wäre es ein
 * Tabulatorschritt ohne Zweck.
 */
const headings = [...document.querySelectorAll(".sl-markdown-content :is(h1, h2, h3, h4)")];

const nameOf = (table: Element) =>
  headings.findLast((heading) => table.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_PRECEDING)?.textContent?.trim();

const fallback = document.documentElement.lang === "de" ? "Tabelle" : "Table";

const observer = new ResizeObserver((entries) =>
  entries.forEach(({ target }) => {
    if (target.scrollWidth > target.clientWidth) {
      target.setAttribute("tabindex", "0");
      target.setAttribute("aria-label", nameOf(target) || fallback);
    } else {
      target.removeAttribute("tabindex");
      target.removeAttribute("aria-label");
    }
  }),
);

document.querySelectorAll(".sl-markdown-content table").forEach((table) => {
  observer.observe(table);
});
