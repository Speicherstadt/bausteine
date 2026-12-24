// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageText, PdfInfo, SearchResult } from "./types.ts";
import { createPdfViewer, type PdfViewer, type PdfViewerOptions, type PdfViewerSource } from "./viewer.ts";

const INFO: PdfInfo = {
  pages: 3,
  sizes: [
    { width: 600, height: 800 },
    { width: 600, height: 800 },
    { width: 800, height: 600 },
  ],
};
const TEXT: PageText = { width: 600, height: 800, truncated: false, lines: [{ rotation: 0, words: [{ text: "Total", x: 60, y: 80, width: 60, height: 12 }] }] };
const HITS: SearchResult = {
  hits: [
    { page: 1, boxes: [{ x: 60, y: 80, width: 60, height: 12 }] },
    { page: 3, boxes: [{ x: 10, y: 10, width: 60, height: 12 }] },
  ],
  truncated: false,
};

/** Lets the promises of the viewer settle */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function source(overrides: Partial<PdfViewerSource> = {}): PdfViewerSource {
  return {
    info: vi.fn(async () => INFO),
    imageUrl: (page, width) => `/pages/${page}?width=${width}`,
    imageWidths: [600, 1000, 1600],
    text: vi.fn(async () => TEXT),
    search: vi.fn(async () => HITS),
    ...overrides,
  };
}

let host: HTMLElement;
let viewer: PdfViewer | null = null;

beforeEach(() => {
  // Without an observer the viewer loads every page at once; happy-dom computes no layout to observe
  vi.stubGlobal("IntersectionObserver", undefined);
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  viewer?.destroy();
  viewer = null;
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(options: Partial<PdfViewerOptions> = {}) {
  viewer = createPdfViewer(host, { source: source(), ...options });
  await settle();
  return viewer;
}

/** A toolbar of `width` pixels: happy-dom lays nothing out, so the observer reports the width the test wants */
function toolbarWidth(width: number) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly report: (entries: { target: Element; contentRect: { width: number } }[]) => void) {}
      observe(target: Element) {
        this.report([{ target, contentRect: { width } }]);
      }
      disconnect() {}
    },
  );
}

/** The viewer with a toolbar narrower than 30rem */
async function openNarrow(options: Partial<PdfViewerOptions> = {}) {
  toolbarWidth(300);
  return open(options);
}

const q = <T extends Element = HTMLElement>(selector: string) => host.querySelector<T>(selector);
const button = (label: string) => q<HTMLButtonElement>(`[aria-label="${label}"]`);
const press = (element: Element | null, key: string, init: KeyboardEventInit = {}) =>
  element?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));

describe("building", () => {
  it("shows a page box per page with its image, text layer and the page count", async () => {
    await open();
    const pages = host.querySelectorAll(".pdf-viewer-page");
    expect(pages).toHaveLength(3);
    const img = q<HTMLImageElement>(".pdf-viewer-image");
    expect(img?.getAttribute("srcset")).toBe("/pages/1?width=600 600w, /pages/1?width=1000 1000w, /pages/1?width=1600 1600w");
    expect(img?.alt).toBe("Page 1 of 3");
    expect(host.querySelectorAll(".pdf-text-layer")).toHaveLength(3);
    expect(q(".pdf-viewer-page-count")?.textContent).toBe("of 3");
    expect(q<HTMLInputElement>(".pdf-viewer-page-field")?.value).toBe("1");
    // A landscape page stands in its own proportions
    expect((pages[2] as HTMLElement).style.getPropertyValue("aspect-ratio")).toBe(`${800 / 600} / 1`);
  });

  it("takes the app's words", async () => {
    await open({ labels: { pageCount: (n) => `von ${n}`, zoomIn: "Vergrößern" } });
    expect(q(".pdf-viewer-page-count")?.textContent).toBe("von 3");
    expect(button("Vergrößern")).not.toBeNull();
    expect(button("Zoom out")).not.toBeNull();
  });

  it("leaves out search and download when the viewer has none, and print when the app lists it not", async () => {
    await open({ source: source({ search: undefined }), toolbar: ["pages", "zoom", "search", "download"] });
    expect(q(".pdf-viewer-search")).toBeNull();
    expect(button("Download")).toBeNull();
    expect(button("Print")).toBeNull();
  });

  it("offers the download as a link with the file name", async () => {
    await open({ download: { url: "/files/7", filename: "invoice.pdf" } });
    const link = q<HTMLAnchorElement>("a[aria-label='Download']");
    expect(link?.getAttribute("download")).toBe("invoice.pdf");
    expect(link?.href).toMatch(/\/files\/7$/);
  });

  it("Angriff: a javascript: URL for the download gets no link", async () => {
    await open({ download: { url: "javascript:alert(1)" } });
    expect(button("Download")).toBeNull();
    expect(host.querySelector("a[href^='javascript']")).toBeNull();
  });

  it("Angriff: a PDF of 100,000 empty pages does not put a box per page into the browser", async () => {
    // A file of 9 MiB, under the 64 MiB of the reader, with 100,000 pages of one dict each: reader.info counts them
    // all. A box each hangs the tab of whoever opens the document for many seconds, and print fetches every page.
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    await open({ source: source({ info: async () => ({ pages: 100_000, sizes: [] }) }) });
    expect(q(".pdf-viewer-error")).toBeNull();
    const boxes = host.querySelectorAll(".pdf-viewer-page").length;
    expect(boxes).toBeGreaterThan(0);
    expect(boxes).toBeLessThanOrEqual(5000);
  }, 120_000);

  it("is gone after destroy and ignores a document that arrives later", async () => {
    let resolve: (info: PdfInfo) => void = () => {};
    viewer = createPdfViewer(host, { source: source({ info: () => new Promise((r) => (resolve = r)) }) });
    viewer.destroy();
    resolve(INFO);
    await settle();
    expect(host.children).toHaveLength(0);
  });
});

describe("paging", () => {
  it("marks previous as unavailable on the first page without taking it out of the tab order", async () => {
    await open();
    expect(button("Previous page")?.getAttribute("aria-disabled")).toBe("true");
    expect(button("Previous page")?.disabled).toBe(false);
    expect(button("Next page")?.getAttribute("aria-disabled")).toBeNull();
  });

  it("jumps to the page typed into the field, and within the document", async () => {
    await open();
    const field = q<HTMLInputElement>(".pdf-viewer-page-field");
    if (!field) throw new Error("no field");
    field.value = "3";
    press(field, "Enter");
    expect(viewer?.state().page).toBe(3);
    expect(button("Next page")?.getAttribute("aria-disabled")).toBe("true");
    field.value = "99";
    press(field, "Enter");
    expect(viewer?.state().page).toBe(3);
    button("Previous page")?.click();
    expect(viewer?.state().page).toBe(2);
  });

  it("shows the page it went to in the field it still has the focus of, not a number beyond the document", async () => {
    await open();
    const field = q<HTMLInputElement>(".pdf-viewer-page-field");
    if (!field) throw new Error("no field");
    field.focus();
    field.value = "99";
    press(field, "Enter");
    expect(viewer?.state().page).toBe(3);
    expect(field.value).toBe("3");
  });

  it("goes to a page the app asks for before the document has arrived", async () => {
    let resolve: (info: PdfInfo) => void = () => {};
    viewer = createPdfViewer(host, { source: source({ info: () => new Promise((r) => (resolve = r)) }) });
    viewer.goToPage(3);
    resolve(INFO);
    await settle();
    expect(viewer.state().page).toBe(3);
  });

  it("goes to the first match of a search that is answered before the document has arrived", async () => {
    let resolve: (info: PdfInfo) => void = () => {};
    const onPage3: SearchResult = { hits: [HITS.hits[1] as SearchResult["hits"][number]], truncated: false };
    viewer = createPdfViewer(host, { source: source({ info: () => new Promise((r) => (resolve = r)), search: async () => onPage3 }) });
    await viewer.search("total");
    resolve(INFO);
    await settle();
    expect(viewer.state().page).toBe(3);
  });

  it("puts the page back into the field for something that is no number", async () => {
    await open();
    const field = q<HTMLInputElement>(".pdf-viewer-page-field");
    if (!field) throw new Error("no field");
    field.value = "abc";
    field.dispatchEvent(new Event("change"));
    expect(field.value).toBe("1");
    expect(viewer?.state().page).toBe(1);
  });
});

describe("zoom and rotation", () => {
  it("steps the zoom with the buttons and widens the pages", async () => {
    await open();
    button("Zoom in")?.click();
    expect(viewer?.state().zoom).toBe(1.25);
    expect(q(".pdf-viewer-pages")?.style.getPropertyValue("width")).toBe("125%");
    expect(q(".pdf-viewer-zoom-value")?.textContent).toBe("125 %");
    // The name begins with what the button shows (WCAG 2.5.3)
    expect(q(".pdf-viewer-zoom-value")?.getAttribute("aria-label")).toBe("125 %, Fit width");
    q<HTMLButtonElement>(".pdf-viewer-zoom-value")?.click();
    expect(viewer?.state().zoom).toBe(1);
  });

  it("stops at the largest step", async () => {
    await open();
    viewer?.setZoom(4);
    expect(button("Zoom in")?.getAttribute("aria-disabled")).toBe("true");
    button("Zoom in")?.click();
    expect(viewer?.state().zoom).toBe(4);
  });

  it("fits the whole page and puts it in the middle of the area, also without padding", async () => {
    await open();
    const area = q(".pdf-viewer-area");
    if (!area) throw new Error("no area");
    // happy-dom lays nothing out: an area of 800 × 700 and pages one below the other
    Object.defineProperty(area, "clientWidth", { value: 800 });
    Object.defineProperty(area, "clientHeight", { value: 700 });
    host.querySelectorAll<HTMLElement>(".pdf-viewer-page").forEach((page, index) => {
      Object.defineProperty(page, "offsetTop", { value: 1000 * index });
      // As high as the zoomed page will stand: the area's height less 20 px, so 10 px stay above and below
      Object.defineProperty(page, "offsetHeight", { value: 680 });
    });
    viewer?.goToPage(2);
    button("Fit page")?.click();
    // 800 wide, an upright page of 600 × 800 stands 1067 high; 700 of it fit
    expect(viewer?.state().zoom).toBeCloseTo(700 / ((800 * 800) / 600), 5);
    expect(area.scrollTop).toBe(1000 - 10);
    expect(viewer?.state().page).toBe(2);
  });

  it("puts a page higher than the area at its top when fitting it, as a long receipt at the smallest zoom", async () => {
    const receipt = { width: 80, height: 2000 };
    await open({ source: source({ info: vi.fn(async () => ({ pages: 3, sizes: [receipt, receipt, receipt] })) }) });
    const area = q(".pdf-viewer-area");
    if (!area) throw new Error("no area");
    Object.defineProperty(area, "clientWidth", { value: 800 });
    Object.defineProperty(area, "clientHeight", { value: 700 });
    host.querySelectorAll<HTMLElement>(".pdf-viewer-page").forEach((page, index) => {
      Object.defineProperty(page, "offsetTop", { value: 6000 * index });
      // 800 wide, the receipt stands 20000 high at zoom 1; even at the smallest zoom far higher than 700
      Object.defineProperty(page, "offsetHeight", { value: 5000 });
    });
    viewer?.goToPage(2);
    button("Fit page")?.click();
    // Its head in view, not 2150 px of it scrolled away above the area
    expect(area.scrollTop).toBe(6000);
    expect(viewer?.state().page).toBe(2);
  });

  it("zooms with Ctrl and plus in the area", async () => {
    await open();
    press(q(".pdf-viewer-area"), "+", { ctrlKey: true });
    expect(viewer?.state().zoom).toBe(1.25);
  });

  it("turns every page a quarter clockwise", async () => {
    await open();
    button("Rotate")?.click();
    expect(viewer?.state().rotation).toBe(90);
    const sheet = q(".pdf-viewer-sheet");
    expect(sheet?.style.getPropertyValue("transform")).toBe("translate(-50%, -50%) rotate(90deg)");
    expect(q(".pdf-viewer-page")?.style.getPropertyValue("aspect-ratio")).toBe(`${800 / 600} / 1`);
  });
});

describe("search", () => {
  async function searchFor(query: string) {
    const field = q<HTMLInputElement>(".pdf-viewer-search-field");
    const form = q<HTMLFormElement>(".pdf-viewer-search");
    if (!field || !form) throw new Error("no search");
    field.value = query;
    form.requestSubmit();
    await settle();
    return { field, form };
  }

  it("marks every match and stands on the first", async () => {
    const src = source();
    await open({ source: src });
    await searchFor("total");
    expect(src.search).toHaveBeenCalledWith("total");
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("1 of 2");
    expect(host.querySelectorAll(".pdf-highlight")).toHaveLength(2);
    expect(q("[data-page='1'] .pdf-highlight-current")).not.toBeNull();
  });

  it("goes to the next match with Enter again and the button, around at the end", async () => {
    await open();
    const { form } = await searchFor("total");
    form.requestSubmit();
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("2 of 2");
    expect(q("[data-page='3'] .pdf-highlight-current")).not.toBeNull();
    button("Next match")?.click();
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("1 of 2");
    press(q(".pdf-viewer-search-field"), "Enter", { shiftKey: true });
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("2 of 2");
  });

  it("says when nothing was found, and that more may follow", async () => {
    await open({ source: source({ search: async () => ({ hits: [], truncated: false }) }) });
    await searchFor("nothing");
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("No matches");
    viewer?.destroy();
    host.replaceChildren();
    await open({ source: source({ search: async () => ({ ...HITS, truncated: true }) }) });
    await searchFor("total");
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("1 of 2+");
  });

  it("drops the answer to an older search that comes after the newer one", async () => {
    const answers: ((result: SearchResult) => void)[] = [];
    await open({ source: source({ search: () => new Promise((r) => answers.push(r)) }) });
    await searchFor("old");
    await searchFor("new");
    answers[1]?.({ hits: [HITS.hits[1] as SearchResult["hits"][number]], truncated: false });
    answers[0]?.(HITS);
    await settle();
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("1 of 1");
    expect(host.querySelectorAll(".pdf-highlight")).toHaveLength(1);
  });

  it("clears the marks for an empty field and hands a failed search to onError", async () => {
    const onError = vi.fn();
    const failing = vi.fn(async () => HITS);
    await open({ source: source({ search: failing }), onError });
    await searchFor("total");
    const field = q<HTMLInputElement>(".pdf-viewer-search-field");
    if (!field) throw new Error("no field");
    field.value = "";
    field.dispatchEvent(new Event("search"));
    await settle();
    expect(host.querySelectorAll(".pdf-highlight")).toHaveLength(0);
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("");
    failing.mockRejectedValueOnce(new Error("busy"));
    await searchFor("again");
    expect(onError).toHaveBeenCalledWith(new Error("busy"));
  });

  it("tries a failed search again with Enter on the same words", async () => {
    const onError = vi.fn();
    const find = vi.fn(async (_query: string) => HITS).mockRejectedValueOnce(new Error("503"));
    await open({ source: source({ search: find }), onError });
    const { form } = await searchFor("total");
    expect(onError).toHaveBeenCalledTimes(1);
    form.requestSubmit();
    await settle();
    expect(find).toHaveBeenCalledTimes(2);
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("1 of 2");
  });

  it("scrolls the place of a mark into the middle of the area, turned with its page, and only the area", async () => {
    const intoView = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const spots: { page: string | undefined; top: string; left: string }[] = [];
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("pdf-viewer-area")) return rect(0, 100, 500, 400);
      if (this.classList.contains("pdf-viewer-spot")) {
        spots.push({ page: this.closest<HTMLElement>(".pdf-viewer-page")?.dataset.page, top: this.style.top, left: this.style.left });
        // Below the area and past its right edge
        return rect(520, 900, 30, 10);
      }
      return rect(0, 0, 0, 0);
    });
    await open();
    const area = q(".pdf-viewer-area");
    if (!area) throw new Error("no area");
    viewer?.show({ page: 2, boxes: [{ x: 300, y: 400, width: 60, height: 12 }] });
    expect(spots).toEqual([{ page: "2", top: "50%", left: "50%" }]);
    // The middle of the spot (905) to the middle of the area (300), and its right edge (550) into it (500)
    expect(area.scrollTop).toBe(605);
    expect(area.scrollLeft).toBe(50);
    // scrollIntoView would also scroll the page around the viewer, and with it the form someone types in
    expect(intoView).not.toHaveBeenCalled();
    // The stand-in goes again; a mark without a box on the page goes to the page instead
    expect(q(".pdf-viewer-spot")).toBeNull();
    viewer?.show({ page: 3, boxes: [] });
    expect(viewer?.state().page).toBe(3);
  });

  it("puts the words of a search the app starts into the field", async () => {
    await open();
    await viewer?.search("total");
    expect(q<HTMLInputElement>(".pdf-viewer-search-field")?.value).toBe("total");
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("1 of 2");
    await viewer?.search("");
    expect(q<HTMLInputElement>(".pdf-viewer-search-field")?.value).toBe("");
  });

  it("shows the app's marks under the matches", async () => {
    await open();
    viewer?.setMarks([{ page: 2, boxes: [{ x: 0, y: 0, width: 300, height: 400 }] }]);
    const mark = q("[data-page='2'] .pdf-highlight");
    expect(mark?.style.width).toBe("50%");
    expect(mark?.classList.contains("pdf-highlight-current")).toBe(false);
  });
});

describe("words", () => {
  it("reports a click on a word with its page", async () => {
    const onWordClick = vi.fn();
    await open({ onWordClick });
    q("[data-page='2'] .pdf-text-word")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onWordClick).toHaveBeenCalledWith(TEXT.lines[0]?.words[0], 2);
  });

  it("ignores the click that ends a text selection", async () => {
    const onWordClick = vi.fn();
    await open({ onWordClick });
    const word = q("[data-page='2'] .pdf-text-word");
    if (!word) throw new Error("no word on page 2");
    const range = document.createRange();
    range.selectNodeContents(word);
    window.getSelection()?.addRange(range);
    word.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    window.getSelection()?.removeAllRanges();
    expect(onWordClick).not.toHaveBeenCalled();
  });
});

describe("errors", () => {
  it("puts a card with a new attempt on a page whose image fails, and keeps the focus in the area", async () => {
    await open();
    q(".pdf-viewer-image")?.dispatchEvent(new Event("error"));
    const card = q("[data-page='1'] .pdf-viewer-page-error");
    expect(card?.textContent).toContain("Page 1 could not be shown.");
    expect(q("[data-page='1'] .pdf-viewer-image")).toBeNull();
    card?.querySelector("button")?.click();
    expect(document.activeElement).toBe(q(".pdf-viewer-area"));
    expect(q("[data-page='1'] .pdf-viewer-page-error")).toBeNull();
    expect(q("[data-page='1'] .pdf-viewer-image")).not.toBeNull();
  });

  it("shows the app's reason when the document cannot be read, and loads again on retry", async () => {
    const info = vi.fn().mockRejectedValueOnce(new Error("503")).mockResolvedValueOnce(INFO);
    await open({ source: source({ info }), describeError: () => ({ message: "Busy, try in a minute.", retry: true }) });
    expect(q(".pdf-viewer-error")?.getAttribute("role")).toBe("alert");
    expect(q(".pdf-viewer-error")?.textContent).toContain("Busy, try in a minute.");
    q<HTMLButtonElement>(".pdf-viewer-error button")?.click();
    await settle();
    expect(info).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll(".pdf-viewer-page")).toHaveLength(3);
  });

  it("offers the download instead when a new attempt cannot help", async () => {
    await open({
      source: source({ info: async () => Promise.reject(new Error("password")) }),
      describeError: () => ({ message: "The PDF is locked.", retry: false }),
      download: { url: "/files/7" },
    });
    expect(q(".pdf-viewer-error button")).toBeNull();
    expect(q<HTMLAnchorElement>(".pdf-viewer-error a")?.textContent).toBe("Download the file");
  });

  it("keeps only the download in the toolbar while there are no pages, and brings the rest back with them", async () => {
    const info = vi.fn().mockRejectedValueOnce(new Error("503")).mockResolvedValueOnce(INFO);
    await open({ source: source({ info }), download: { url: "/files/7" } });
    const shown = () =>
      [...host.querySelectorAll<HTMLElement>(".pdf-viewer-toolbar button, .pdf-viewer-toolbar a, .pdf-viewer-toolbar input")]
        .filter((e) => !e.closest("[hidden]"))
        .map((e) => e.getAttribute("aria-label"));
    expect(shown()).toEqual(["Download"]);
    q<HTMLButtonElement>(".pdf-viewer-error button")?.click();
    await settle();
    expect(shown()).toContain("Page");
    expect(shown()).toContain("Print");
  });

  it("Angriff: a reason with markup stays text", async () => {
    await open({
      source: source({ info: async () => Promise.reject(new Error("x")) }),
      describeError: () => ({ message: '<img src=x onerror="alert(1)">', retry: false }),
    });
    expect(q(".pdf-viewer-error img")).toBeNull();
    expect(q(".pdf-viewer-error p")?.textContent).toBe('<img src=x onerror="alert(1)">');
  });
});

describe("print", () => {
  it("prints every page from its image and takes the images away afterwards", async () => {
    let printed: string[] = [];
    // happy-dom has no print dialog
    vi.stubGlobal("print", () => {
      printed = Array.from(document.querySelectorAll(".pdf-viewer-print img"), (img) => img.getAttribute("src") ?? "");
      window.dispatchEvent(new Event("afterprint"));
    });
    await open();
    // happy-dom loads no images: they count as done when they fail
    const loading = vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    button("Print")?.click();
    expect(button("Print")?.getAttribute("aria-disabled")).toBe("true");
    await vi.waitFor(() => expect(printed).toHaveLength(3));
    expect(printed[0]).toBe("/pages/1?width=1600");
    await vi.waitFor(() => expect(document.querySelector(".pdf-viewer-print")).toBeNull());
    expect(button("Print")?.getAttribute("aria-disabled")).toBeNull();
    loading.mockRestore();
  });
});

describe("pages near the view", () => {
  /** An observer the test drives: which pages come near and which go away */
  function fakeObserver() {
    const observers: { callback: IntersectionObserverCallback }[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn(function (this: object, callback: IntersectionObserverCallback) {
        observers.push({ callback });
        return Object.assign(this, { observe: () => {}, disconnect: () => {}, unobserve: () => {} });
      }),
    );
    return (near: Record<number, boolean>) => {
      const entries = Object.entries(near).map(([page, isIntersecting]) => ({
        target: host.querySelector(`[data-page='${page}']`),
        isIntersecting,
      }));
      observers.at(-1)?.callback(entries as unknown as IntersectionObserverEntry[], {} as IntersectionObserver);
    };
  }
  const sizes = (page: number) => q<HTMLImageElement>(`[data-page='${page}'] .pdf-viewer-image`)?.sizes;
  const measured = () => {
    const area = q(".pdf-viewer-area");
    if (area) Object.defineProperty(area, "clientWidth", { value: 800 });
  };

  it("load only when they come near", async () => {
    const near = fakeObserver();
    await open();
    expect(host.querySelectorAll(".pdf-viewer-image")).toHaveLength(0);
    near({ 1: true });
    expect(host.querySelectorAll(".pdf-viewer-image")).toHaveLength(1);
  });

  it("follow a zoom only near the view, a far page when it comes near", async () => {
    const near = fakeObserver();
    await open();
    measured();
    near({ 1: true, 3: true });
    near({ 3: false });
    viewer?.setZoom(2);
    expect(sizes(1)).toBe("1600px");
    // Page 3 has its image already, but far away it keeps its width: no new request for it
    expect(sizes(3)).not.toBe("1600px");
    near({ 3: true });
    // Page 3 is landscape (800 × 600) and upright: as wide as the area at zoom 2
    expect(sizes(3)).toBe("1600px");
  });
});

describe("a card without the download", () => {
  it("offers no download when the app says the file itself is gone", async () => {
    await open({
      source: source({ info: async () => Promise.reject(new Error("409")) }),
      describeError: () => ({ message: "The file is missing.", retry: false, download: false }),
      download: { url: "/files/7" },
    });
    expect(q(".pdf-viewer-error")?.textContent).toContain("The file is missing.");
    expect(q(".pdf-viewer-error a")).toBeNull();
    expect(q(".pdf-viewer-error button")).toBeNull();
  });
});

describe("the app's layer on each page", () => {
  it("hands each page a layer in its sheet, so what the app puts there turns and zooms along, and takes it back at the end", async () => {
    const cleanups: number[] = [];
    const overlay = vi.fn((page: number, element: HTMLElement, _size: { width: number; height: number }) => {
      const label = document.createElement("button");
      label.textContent = `Mark on ${page}`;
      element.append(label);
      return () => cleanups.push(page);
    });
    await open({ pageOverlay: overlay });
    expect(overlay).toHaveBeenCalledTimes(3);
    // With the size of the page in points, as the boxes of words and marks
    expect(overlay).toHaveBeenLastCalledWith(3, expect.anything(), { width: 800, height: 600 });
    for (const page of [1, 2, 3]) {
      const layer = q(`[data-page='${page}'] .pdf-viewer-sheet > .pdf-viewer-overlay`);
      expect(layer?.textContent).toBe(`Mark on ${page}`);
      // Over the text and the marks, without taking their clicks: only what the app puts there takes them
      expect(layer?.style.pointerEvents).toBe("none");
      expect(layer?.style.userSelect).toBe("none");
      expect(layer?.previousElementSibling?.classList.contains("pdf-highlight-layer")).toBe(true);
    }
    viewer?.destroy();
    expect(cleanups).toEqual([1, 2, 3]);
  });

  it("hands no layer before the pages are there, and none for a document that cannot be read", async () => {
    const overlay = vi.fn();
    await open({ source: source({ info: async () => Promise.reject(new Error("password")) }), pageOverlay: overlay });
    expect(overlay).not.toHaveBeenCalled();
    expect(q(".pdf-viewer-overlay")).toBeNull();
  });

  it("gives an error in the app's code to onError and builds the other pages and their layers", async () => {
    const onError = vi.fn();
    const taken: number[] = [];
    const broken = new Error("layer 2");
    const gone = new Error("cleanup 1");
    await open({
      onError,
      pageOverlay: (page, element) => {
        if (page === 2) throw broken;
        element.append(document.createElement("i"));
        return () => {
          taken.push(page);
          if (page === 1) throw gone;
        };
      },
    });
    expect(onError).toHaveBeenCalledWith(broken);
    expect(host.querySelectorAll(".pdf-viewer-page")).toHaveLength(3);
    expect(q(".pdf-viewer-error")).toBeNull();
    expect(q("[data-page='3'] .pdf-viewer-overlay i")).not.toBeNull();
    viewer?.destroy();
    // The cleanup after the one that threw still runs, and the viewer still goes
    expect(taken).toEqual([1, 3]);
    expect(onError).toHaveBeenLastCalledWith(gone);
    expect(host.children).toHaveLength(0);
  });

  it("keeps the layer when the image of the page fails, and the word clicks go on under it", async () => {
    const onWordClick = vi.fn();
    await open({ pageOverlay: (_page, element) => element.append(document.createElement("i")), onWordClick });
    q(".pdf-viewer-image")?.dispatchEvent(new Event("error"));
    expect(q("[data-page='1'] .pdf-viewer-overlay i")).not.toBeNull();
    q("[data-page='2'] .pdf-text-word")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onWordClick).toHaveBeenCalledWith(expect.objectContaining({ text: "Total" }), 2);
  });
});

describe("the toolbar from parts", () => {
  const parts = () => [...(q(".pdf-viewer-toolbar")?.children ?? [])].filter((part) => !part.matches(".pdf-viewer-more, .pdf-viewer-more-panel"));

  it("shows the parts in the app's order, its own elements among them", async () => {
    const mine = document.createElement("a");
    mine.textContent = "Open";
    await open({ toolbar: ["pages", "spacer", "zoom", "rotate", mine] });
    const kinds = parts().map((part) =>
      part === mine ? "mine" : (part.className.match(/pdf-viewer-(paging|spacer|zoom)\b/)?.[1] ?? part.getAttribute("aria-label")),
    );
    expect(kinds).toEqual(["paging", "spacer", "zoom", "Rotate", "mine"]);
    expect(button("Fit page")).toBeNull();
    expect(button("Print")).toBeNull();
  });

  it("keeps the app's own elements while there are no pages, where the built-in parts are hidden", async () => {
    const mine = document.createElement("a");
    await open({ source: source({ info: async () => Promise.reject(new Error("password")) }), toolbar: ["zoom", mine] });
    expect(q(".pdf-viewer-zoom")?.hidden).toBe(true);
    expect(mine.hidden).toBe(false);
  });

  it("builds no toolbar with toolbar: false", async () => {
    await open({ toolbar: false });
    expect(q(".pdf-viewer-toolbar")).toBeNull();
    expect(q(".pdf-viewer-page")).not.toBeNull();
  });

  it("puts a toolbar where the app wants it, which follows the viewer and goes with it", async () => {
    await open({ toolbar: false });
    const elsewhere = document.createElement("div");
    document.body.append(elsewhere);
    const toolbar = viewer?.createToolbar(["pages", "zoom"]);
    elsewhere.append(toolbar?.element as HTMLElement);
    viewer?.setZoom(1.25);
    expect(elsewhere.querySelector(".pdf-viewer-zoom-value")?.textContent).toBe("125 %");
    elsewhere.querySelector<HTMLButtonElement>("[aria-label='Next page']")?.click();
    expect(viewer?.state().page).toBe(2);
    toolbar?.destroy();
    expect(elsewhere.querySelector(".pdf-viewer-toolbar")).toBeNull();
    // Gone, it follows no more
    viewer?.setZoom(1);
    const again = viewer?.createToolbar();
    elsewhere.append(again?.element as HTMLElement);
    viewer?.destroy();
    viewer = null;
    expect(elsewhere.querySelector(".pdf-viewer-toolbar")).toBeNull();
    elsewhere.remove();
  });

  it("tells the app of every change, and stops when asked", async () => {
    await open();
    const seen: number[] = [];
    const stop = viewer?.subscribe((state) => seen.push(state.zoom));
    viewer?.setZoom(1.25);
    stop?.();
    viewer?.setZoom(1.5);
    expect(seen).toEqual([1, 1.25]);
  });

  it("gives an error in the app's listener to onError, and the toolbar goes on", async () => {
    const onError = vi.fn();
    await open({ onError });
    viewer?.subscribe((state) => {
      if (state.zoom > 1) throw new Error("listener");
    });
    viewer?.setZoom(1.25);
    expect(onError).toHaveBeenCalledWith(new Error("listener"));
    expect(q(".pdf-viewer-zoom-value")?.textContent).toBe("125 %");
  });
});

describe("the paging and fit page in a narrow toolbar", () => {
  async function withStyles(test: () => Promise<void>) {
    const style = document.createElement("style");
    style.textContent = readFileSync(`${import.meta.dirname}/viewer.css`, "utf8");
    document.head.append(style);
    try {
      await test();
    } finally {
      style.remove();
    }
  }
  const shown = (label: string) => getComputedStyle(button(label) as HTMLElement).display !== "none";

  it("leaves out the arrows and keeps the field with the page count", () =>
    withStyles(async () => {
      await openNarrow();
      expect(shown("Previous page")).toBe(false);
      expect(shown("Next page")).toBe(false);
      expect(getComputedStyle(q(".pdf-viewer-page-field") as HTMLElement).display).not.toBe("none");
      expect(q(".pdf-viewer-page-count")?.textContent).toBe("of 3");
      // A narrow column fills its width anyway; the row stays one
      expect(shown("Fit page")).toBe(false);
      expect(shown("Rotate")).toBe(true);
    }));

  it("keeps the arrows in a wide toolbar", () =>
    withStyles(async () => {
      await open();
      expect(shown("Previous page")).toBe(true);
      expect(shown("Next page")).toBe(true);
      expect(shown("Fit page")).toBe(true);
    }));
});

describe("a narrow toolbar keeps one row", () => {
  /** Every part 50 pixels wide in the row and behind „More“, as happy-dom lays nothing out; fit page is not shown when narrow */
  function partsOf50() {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      const inToolbar = this.parentElement?.matches(".pdf-viewer-toolbar, .pdf-viewer-more-panel");
      const narrowHidden = this.classList.contains("pdf-viewer-fit") || this.hidden;
      return inToolbar && !narrowHidden ? 50 : 0;
    });
  }
  const row = () =>
    [...(q(".pdf-viewer-toolbar")?.children ?? [])]
      .filter((part) => !(part as HTMLElement).hidden && !part.matches(".pdf-viewer-more-panel"))
      .map((part) => part.getAttribute("aria-label") ?? part.className.replace(/pdf-viewer-(group )?/g, ""));
  const behindMore = () => [...(q(".pdf-viewer-more-panel")?.children ?? [])].map((part) => part.getAttribute("aria-label") ?? part.className);

  it("puts what does not fit behind „More“, from the end of the app's list, and keeps the search in the row", async () => {
    partsOf50();
    toolbarWidth(200);
    await open({ toolbar: ["pages", "zoom", "search", "rotate", "print"] });
    // pages, zoom, search, rotate, print: 250 pixels; with „More“ only three fit into 200
    expect(row()).toEqual(["paging", "zoom", "search", "More"]);
    expect(behindMore()).toEqual(["Rotate", "Print"]);
    const more = button("More");
    expect(more?.getAttribute("aria-expanded")).toBe("false");
    expect(q(".pdf-viewer-more-panel")?.hidden).toBe(true);
    more?.click();
    expect(more?.getAttribute("aria-expanded")).toBe("true");
    expect(q(".pdf-viewer-more-panel")?.hidden).toBe(false);
    // The parts work there as in the row
    button("Rotate")?.click();
    expect(viewer?.state().rotation).toBe(90);
  });

  it("has no „More“ when everything fits, and none in a wide toolbar", async () => {
    partsOf50();
    toolbarWidth(400);
    await open({ toolbar: ["pages", "zoom", "rotate", "print"] });
    expect(button("More")?.hidden).toBe(true);
    expect(behindMore()).toEqual([]);
  });

  it("closes „More“ with Escape and gives the focus back to it, and on a click outside", async () => {
    partsOf50();
    toolbarWidth(150);
    await open({ toolbar: ["pages", "zoom", "rotate", "print"] });
    const more = button("More");
    more?.click();
    press(button("Print"), "Escape");
    expect(q(".pdf-viewer-more-panel")?.hidden).toBe(true);
    expect(document.activeElement).toBe(more);
    more?.click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(q(".pdf-viewer-more-panel")?.hidden).toBe(true);
  });

  /** An observer whose toolbar width the test sets later, as a window that is resized */
  function resizable() {
    const reports = new Map<Element, (width: number) => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly report: (entries: { target: Element; contentRect: { width: number } }[]) => void) {}
        observe(target: Element) {
          reports.set(target, (width) => this.report([{ target, contentRect: { width } }]));
        }
        disconnect() {}
      },
    );
    return (width: number, target = q(".pdf-viewer-toolbar")) => {
      if (target) reports.get(target)?.(width);
    };
  }

  it("removes an empty More when the app hides its button with CSS", async () => {
    partsOf50();
    const own = document.createElement("button");
    const report = resizable();
    Object.defineProperty(own, "offsetWidth", { get: () => (getComputedStyle(own).display === "none" ? 0 : 100) });
    own.setAttribute("aria-label", "Custom");
    await open({ toolbar: ["rotate", "print", own] });
    report(180);
    expect(behindMore()).toEqual(["Custom"]);
    own.style.display = "none";
    report(0, own);
    expect(button("More")?.hidden).toBe(true);
    expect(behindMore()).toEqual([]);
    own.style.removeProperty("display");
    report(100, own);
    expect(behindMore()).toEqual(["Custom"]);
  });

  it("keeps the contents of More inert only while it is closed", async () => {
    partsOf50();
    toolbarWidth(150);
    await open({ toolbar: ["pages", "zoom", "rotate", "print"] });
    const panel = q(".pdf-viewer-more-panel");
    expect(panel?.inert).toBe(true);
    button("More")?.click();
    expect(panel?.inert).toBe(false);
    press(button("Print"), "Escape");
    expect(panel?.inert).toBe(true);
  });

  it.each(["first", "last"])("makes room when the %s app button grows and restores the row when it shrinks", async (position) => {
    partsOf50();
    const own = document.createElement("button");
    const report = resizable();
    let width = 50;
    Object.defineProperty(own, "offsetWidth", { get: () => width });
    own.setAttribute("aria-label", "Custom");
    await open({ toolbar: position === "first" ? [own, "rotate", "print"] : ["rotate", "print", own] });
    report(180);
    expect(behindMore()).toEqual([]);
    width = 100;
    report(width, own);
    expect(behindMore()).toEqual(position === "first" ? ["Rotate", "Print"] : ["Custom"]);
    width = 50;
    report(width, own);
    expect(behindMore()).toEqual([]);
  });

  it("does not count fit page, hidden in a narrow toolbar, after the toolbar was wide", async () => {
    partsOf50();
    const report = resizable();
    await open({ toolbar: ["pages", "zoom", "fit", "rotate", "print"] });
    report(600);
    // Narrow: pages, zoom, rotate and print are 200 pixels and fit into 220
    report(220);
    expect(button("More")?.hidden).toBe(true);
    expect(behindMore()).toEqual([]);
  });

  it("counts the gaps on both sides of a spacer, so the narrow row does not overflow", async () => {
    partsOf50();
    const report = resizable();
    await open({ toolbar: ["pages", "spacer", "zoom", "rotate"] });
    (q(".pdf-viewer-toolbar") as HTMLElement).style.columnGap = "10px";
    // In the row: 50 + 10 + spacer + 10 + 50 + 10 + 50 = 180 pixels, more than 175
    report(175);
    expect(button("More")?.hidden).toBe(false);
  });

  it("closes „More“ with Escape while the focus is still on the button that opened it", async () => {
    partsOf50();
    toolbarWidth(150);
    await open({ toolbar: ["pages", "zoom", "rotate", "print"] });
    const more = button("More");
    more?.focus();
    more?.click();
    expect(q(".pdf-viewer-more-panel")?.hidden).toBe(false);
    press(more, "Escape");
    expect(q(".pdf-viewer-more-panel")?.hidden).toBe(true);
    expect(document.activeElement).toBe(more);
  });

  it("leaves a part in its place when the state changes, so it keeps the focus", async () => {
    partsOf50();
    toolbarWidth(200);
    await open({ toolbar: ["pages", "zoom", "rotate", "print"] });
    const zoomIn = button("Zoom in");
    zoomIn?.focus();
    const moved = vi.spyOn(Node.prototype, "insertBefore");
    zoomIn?.click();
    expect(viewer?.state().zoom).toBe(1.25);
    expect(moved).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(zoomIn);
  });
});

describe("going", () => {
  it("goes all the same when the app's onError throws on an error of its own cleanup", async () => {
    await open({
      pageOverlay: () => () => {
        throw new Error("cleanup");
      },
      onError: (error) => {
        throw error;
      },
    });
    expect(() => viewer?.destroy()).toThrow("cleanup");
    expect(q(".pdf-viewer")).toBeNull();
  });
});

describe("a narrow toolbar", () => {
  it("lays itself out narrow below 30rem of its own width, without an option of the app", async () => {
    await openNarrow();
    expect(q(".pdf-viewer-toolbar")?.hasAttribute("data-narrow")).toBe(true);
  });

  it("stays wide from 30rem on", async () => {
    toolbarWidth(480);
    await open();
    expect(q(".pdf-viewer-toolbar")?.hasAttribute("data-narrow")).toBe(false);
  });
});

describe("a document of one page", () => {
  it("leaves out the paging, which has nothing to do, and keeps zoom, rotation and the rest", async () => {
    await open({ source: source({ info: async () => ({ pages: 1, sizes: [{ width: 600, height: 800 }] }) }) });
    const shown = (label: string) => {
      const element = button(label) ?? q(`[aria-label^="${label}"]`);
      return Boolean(element) && !element?.closest("[hidden]");
    };
    expect(shown("Page")).toBe(false);
    expect(shown("Next page")).toBe(false);
    expect(shown("Zoom in")).toBe(true);
    expect(shown("Rotate")).toBe(true);
    expect(shown("Search in document")).toBe(true);
  });
});

describe("the download only on the card", () => {
  it("leaves the download out of a toolbar without it, and keeps it on the card", async () => {
    await open({
      source: source({ info: async () => Promise.reject(new Error("password")) }),
      describeError: () => ({ message: "The PDF is locked.", retry: false }),
      download: { url: "/files/7" },
      toolbar: ["pages", "zoom", "print"],
    });
    expect(q(".pdf-viewer-toolbar a")).toBeNull();
    expect(q<HTMLAnchorElement>(".pdf-viewer-error a")?.getAttribute("href")).toContain("/files/7");
    // Print has nothing to do without pages
    expect(button("Print")?.hidden).toBe(true);
  });
});

describe("the search behind a button in a narrow toolbar", () => {
  const toggle = () => q<HTMLButtonElement>(".pdf-viewer-search-toggle");
  const form = () => q<HTMLFormElement>(".pdf-viewer-search");
  const field = () => q<HTMLInputElement>(".pdf-viewer-search-field");

  it("opens the field with the button and puts the focus there", async () => {
    await openNarrow();
    expect(toggle()?.getAttribute("aria-label")).toBe("Search in document");
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(form()?.hasAttribute("data-open")).toBe(false);
    toggle()?.click();
    expect(form()?.hasAttribute("data-open")).toBe(true);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(field());
  });

  it("closes again with Escape in the empty field, and gives the focus back to the button", async () => {
    await openNarrow();
    toggle()?.click();
    press(field(), "Escape");
    expect(form()?.hasAttribute("data-open")).toBe(false);
    expect(document.activeElement).toBe(toggle());
  });

  /** With the stylesheet of the viewer, which shows either the button or the field */
  async function withStyles(test: () => Promise<void>) {
    const style = document.createElement("style");
    style.textContent = readFileSync(`${import.meta.dirname}/viewer.css`, "utf8");
    document.head.append(style);
    try {
      await test();
    } finally {
      style.remove();
    }
  }

  it("closes with Escape also under the styles of the viewer, where the open search hides the button", () =>
    withStyles(async () => {
      await openNarrow();
      toggle()?.click();
      press(field(), "Escape");
      expect(form()?.hasAttribute("data-open")).toBe(false);
      expect(document.activeElement).toBe(toggle());
    }));

  it("ends a standing search on Escape in a field emptied by hand, so it stays closed when the page changes", async () => {
    await openNarrow();
    await viewer?.search("total");
    await settle();
    field()?.focus();
    // Deleted with Backspace: the field fires no search event, the search still stands
    (field() as HTMLInputElement).value = "";
    press(field(), "Escape");
    await settle();
    // A later state of the toolbar that leaves the focus where it is, as scrolling to another page
    viewer?.goToPage(3);
    await settle();
    expect(form()?.hasAttribute("data-open")).toBe(false);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    // The open search hides the button: it would hold the focus out of sight
    expect(document.activeElement).toBe(toggle());
    expect(q(".pdf-viewer-search-status")?.textContent).toBe("");
  });

  it("keeps the focus in the field on Escape in a wide toolbar, where the button never shows", () =>
    withStyles(async () => {
      await open();
      field()?.focus();
      press(field(), "Escape");
      expect(getComputedStyle(field() as HTMLElement).display).not.toBe("none");
      expect(document.activeElement).toBe(field());
    }));

  it("keeps the field open while a search stands, and opens it for a search the app starts", async () => {
    await openNarrow();
    await viewer?.search("total");
    expect(form()?.hasAttribute("data-open")).toBe(true);
    press(field(), "Escape");
    // Escape with words in the field leaves the clearing to the field itself
    expect(form()?.hasAttribute("data-open")).toBe(true);
  });
});
