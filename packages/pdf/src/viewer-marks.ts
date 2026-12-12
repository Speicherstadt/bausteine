/*
 * What the viewer marks and finds: the app's own marks, the search with its current match, and print.
 */
import type { Highlight } from "./highlight-layer.ts";
import type { SearchHit } from "./types.ts";
import { offeredWidth } from "./view.ts";
import { goToPage, refresh, type Search, type ViewerState } from "./viewer-layout.ts";
import { PRINT_WIDTH, printImages } from "./viewer-print.ts";

/** The app's marks and the matches of the search, page by page; the current match drawn stronger */
export function paintMarks(v: ViewerState): void {
  const byPage = new Map<number, Highlight[]>();
  const add = (hit: SearchHit, current: boolean) => {
    byPage.set(hit.page, [...(byPage.get(hit.page) ?? []), { boxes: hit.boxes, current }]);
  };
  for (const mark of v.marks) add(mark, false);
  const search = v.search;
  for (const [index, hit] of (search?.hits ?? []).entries()) add(hit, index === search?.current);
  for (const p of v.pages) p.setHighlights(byPage.get(p.number) ?? []);
}

/** Scrolls the current mark of a page into the middle, or else to the page */
export function show(v: ViewerState, mark: SearchHit): void {
  // Before the document arrived: goToPage keeps the page for then
  if (v.pages.length === 0) {
    goToPage(v, mark.page);
    return;
  }
  const target = v.pages[mark.page - 1];
  if (!target) return;
  target.load();
  const current = target.currentHighlight();
  if (current) current.scrollIntoView({ block: "center", inline: "nearest" });
  else goToPage(v, mark.page);
}

export function showMatch(v: ViewerState, index: number): void {
  const search = v.search;
  if (!search || search.hits.length === 0) return;
  search.current = ((index % search.hits.length) + search.hits.length) % search.hits.length;
  paintMarks(v);
  const hit = search.hits[search.current];
  if (hit) show(v, hit);
  refresh(v);
}

export async function runSearch(v: ViewerState, query: string): Promise<void> {
  const find = v.options.source.search;
  if (!find) return;
  if (query.trim() === "") {
    v.search = null;
    paintMarks(v);
    refresh(v);
    return;
  }
  const mine: Search = { query, hits: [], current: 0, more: false, busy: true };
  v.search = mine;
  refresh(v);
  try {
    const result = await find(query);
    // A newer search or the end of the viewer came in between
    if (v.search !== mine || v.destroyed) return;
    Object.assign(mine, { hits: result.hits, more: result.truncated, busy: false });
    if (mine.hits.length > 0) showMatch(v, 0);
    else paintMarks(v);
  } catch (error) {
    if (v.search !== mine || v.destroyed) return;
    // Shown as "no matches"; the app learns why
    mine.busy = false;
    v.onError(error);
  }
  refresh(v);
}

export async function print(v: ViewerState): Promise<void> {
  if (v.printing || v.pages.length === 0) return;
  v.printing = true;
  refresh(v);
  try {
    const width = offeredWidth(v.options.source.imageWidths, PRINT_WIDTH);
    const urls = v.pages.map((p) => v.options.source.imageUrl(p.number, width));
    await printImages(v.win, urls, (n) => v.labels.pageImage(n, v.pages.length));
  } catch (error) {
    v.onError(error);
  } finally {
    v.printing = false;
    if (!v.destroyed) refresh(v);
  }
}
