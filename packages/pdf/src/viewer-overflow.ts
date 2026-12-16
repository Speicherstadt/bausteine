/*
 * The narrow toolbar stays one row: the parts that do not fit go, from the end of the app's list, behind a button
 * „More“ at its end, and come back when there is room. Only parts whose place changes are moved, so a button keeps the
 * focus when the zoom changes. The spacer gives its room first; the search stays, it is one button until it is opened
 * and then takes a row of its own.
 */
import { create } from "./dom.ts";
import { icon } from "./viewer-icons.ts";
import type { PdfViewerLabels } from "./viewer-labels.ts";

export interface OverflowPart {
  element: HTMLElement;
  /** Never goes behind „More“ */
  stays?: boolean;
  /** Takes the room that is left, and none when there is none */
  grows?: boolean;
}

export interface Overflow {
  /** Lays the parts out again for the width of the toolbar's content, narrow or not */
  fit: (width: number, narrow: boolean) => void;
  stop: () => void;
}

let panels = 0;

/** Puts `wanted` into `box` in this order before `end`, moving only what is not yet in its place */
function arrange(box: HTMLElement, wanted: HTMLElement[], end: Node | null) {
  const set = new Set(wanted);
  let cursor = box.firstChild;
  for (const element of wanted) {
    while (cursor && cursor !== end && !set.has(cursor as HTMLElement)) cursor = cursor.nextSibling;
    if (cursor === element) cursor = cursor.nextSibling;
    else box.insertBefore(element, cursor ?? end);
  }
}

export function createOverflow(toolbar: HTMLElement, labels: PdfViewerLabels, parts: OverflowPart[]): Overflow {
  const doc = toolbar.ownerDocument;
  const more = create(doc, "button", "pdf-viewer-button pdf-viewer-more");
  more.type = "button";
  more.setAttribute("aria-label", labels.more);
  more.title = labels.more;
  more.append(icon(doc, "more"));
  const panel = create(doc, "div", "pdf-viewer-more-panel");
  panel.id = `pdf-viewer-more-${++panels}`;
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", labels.more);
  more.setAttribute("aria-controls", panel.id);
  toolbar.append(more, panel);
  const widths = new Map<HTMLElement, number>();
  const setOpen = (open: boolean) => {
    panel.hidden = !open;
    panel.inert = !open;
    more.setAttribute("aria-expanded", String(open));
  };
  setOpen(false);
  more.hidden = true;
  more.addEventListener("click", () => setOpen(panel.hidden !== false));
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    setOpen(false);
    more.focus();
  });
  // Also while the focus is still on „More“ itself
  toolbar.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || panel.hidden !== false) return;
    const inside = panel.contains(doc.activeElement) || doc.activeElement === more;
    setOpen(false);
    if (inside) more.focus();
  });
  const outside = (event: Event) => {
    if (!panel.hidden && !toolbar.contains(event.target as Node)) setOpen(false);
  };
  doc.addEventListener("pointerdown", outside);

  /**
   * The width a part takes in the row: measured there, also 0 for one the narrow toolbar does not show (fit page); one
   * behind „More“ keeps its last width if it cannot be measured
   */
  const width = (element: HTMLElement) => {
    // The open search stands in a row of its own
    if (element.hasAttribute("data-open") || element.hidden) return 0;
    const measured = element.offsetWidth;
    if (element.parentNode !== toolbar && !measured) return widths.get(element) ?? 0;
    widths.set(element, measured);
    return measured;
  };
  let wasNarrow: boolean | null = null;

  const fit = (room: number, narrow: boolean) => {
    if (narrow !== wasNarrow) {
      // Wide and narrow show other parts (fit page) at other widths: all back into the row to be measured anew
      wasNarrow = narrow;
      widths.clear();
      arrange(
        toolbar,
        parts.map((part) => part.element),
        more,
      );
    }
    const shown = parts.filter((part) => !part.grows && width(part.element) > 0);
    // A spacer in the row has a gap on each side
    const spacers = parts.filter((part) => part.grows && !part.element.hidden).length;
    const gap = Number.parseFloat(doc.defaultView?.getComputedStyle(toolbar).columnGap ?? "") || 0;
    const need = (list: OverflowPart[]) => list.reduce((sum, part) => sum + width(part.element), 0) + gap * Math.max(list.length - 1 + spacers, 0);
    const kept = [...shown];
    const away = new Set<OverflowPart>();
    if (narrow && room > 0 && need(kept) > room) {
      more.hidden = false;
      const button = more.offsetWidth || (widths.get(more) ?? 0);
      for (let i = kept.length - 1; i >= 0 && need(kept) + gap + button > room; i--) {
        const part = kept[i];
        if (!part || part.stays) continue;
        away.add(part);
        kept.splice(i, 1);
      }
    }
    // A part hidden now (paging without pages) goes back into the row, so it is measured when it shows
    arrange(
      toolbar,
      parts.filter((part) => !away.has(part)).map((part) => part.element),
      more,
    );
    arrange(
      panel,
      parts.filter((part) => away.has(part)).map((part) => part.element),
      null,
    );
    more.hidden = away.size === 0;
    if (more.offsetWidth > 0) widths.set(more, more.offsetWidth);
    if (away.size === 0) setOpen(false);
  };

  return { fit, stop: () => doc.removeEventListener("pointerdown", outside) };
}
