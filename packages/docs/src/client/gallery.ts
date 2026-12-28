const CONTENT = ".sl-markdown-content";

/** Die Überschrift, unter der ein Bild steht, als Titel in der Galerie */
const headingOf = (image: HTMLImageElement, headings: HTMLElement[]) =>
  headings.findLast((heading) => heading.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING)?.textContent?.trim();

const slideOf = (image: HTMLImageElement, title: string | undefined) => {
  const slide = document.createElement("figure");
  // Am Handy ist ein hohes Bild höher als der Schirm: mit der Tastatur rollbar
  slide.tabIndex = 0;
  const large = document.createElement("img");
  large.alt = image.alt;
  // Dieselben Fassungen, nur darf der Browser jetzt die größte nehmen
  large.sizes = "100vw";
  large.srcset = image.srcset;
  large.src = image.currentSrc || image.src;
  large.width = Number(image.getAttribute("width")) || image.naturalWidth;
  large.height = Number(image.getAttribute("height")) || image.naturalHeight;
  large.loading = "lazy";
  const caption = document.createElement("figcaption");
  if (title) caption.append(Object.assign(document.createElement("strong"), { textContent: title }));
  // Der Text ist schon das alt des Bildes: Vorleser sollen ihn nicht zweimal sagen
  const description = Object.assign(document.createElement("span"), { textContent: image.alt });
  description.ariaHidden = "true";
  caption.append(description);
  slide.append(large, caption);
  return slide;
};

export const setUpGallery = (dialog: HTMLDialogElement) => {
  const images = [...document.querySelectorAll<HTMLImageElement>(`${CONTENT} img`)].filter((image) => !image.closest("a, button, .no-gallery") && image.alt);
  const track = dialog.querySelector<HTMLElement>(".dt-gallery-track");
  const count = dialog.querySelector<HTMLElement>(".dt-gallery-count");
  if (!images.length || !track || !count) return;

  const headings = [...document.querySelectorAll<HTMLElement>("main :is(h2, h3)")];
  const state: {
    shown: HTMLImageElement[];
    current: number;
    /** Wohin Pfeil oder Knopf gerade rollt; Bilder dazwischen zählen nicht */
    target?: number | undefined;
    settling?: ReturnType<typeof setTimeout>;
  } = { shown: [], current: 0 };

  const mark = (index: number) => {
    const focused = document.activeElement;
    state.current = index;
    count.textContent = `${index + 1} / ${state.shown.length}`;
    // Nur das gezeigte Bild für Tastatur und Vorleser
    for (const [position, slide] of [...track.children].entries()) {
      slide.toggleAttribute("inert", position !== index);
    }
    for (const button of dialog.querySelectorAll<HTMLElement>("[data-step]")) {
      const neighbour = index + Number(button.dataset.step);
      // Nicht `disabled`: Der Knopf verlöre am letzten Bild den Fokus
      button.ariaDisabled = String(neighbour < 0 || neighbour >= state.shown.length);
    }
    // Wird das fokussierte Bild unerreichbar oder der Knopf unsichtbar, fiele der Fokus auf die Seite
    // und die Pfeiltasten wären tot: dann zum gezeigten Bild
    if (focused?.closest("[inert], [aria-disabled='true']")) {
      (track.children[index] as HTMLElement | undefined)?.focus({ preventScroll: true });
    }
  };

  const goTo = (index: number, behavior: ScrollBehavior = "auto") => {
    if (index < 0 || index >= state.shown.length) return;
    state.target = behavior === "instant" ? undefined : index;
    track.scrollTo({ left: index * track.clientWidth, behavior });
    mark(index);
  };

  const open = (image: HTMLImageElement) => {
    // Von Hell/Dunkel und Rechner/Handy steht immer nur eine Fassung da
    state.shown = images.filter((candidate) => candidate.checkVisibility());
    track.replaceChildren(...state.shown.map((candidate) => slideOf(candidate, headingOf(candidate, headings))));
    dialog.showModal();
    goTo(state.shown.indexOf(image), "instant");
  };

  for (const image of images) {
    image.tabIndex = 0;
    image.role = "button";
    image.ariaHasPopup = "dialog";
    image.ariaLabel = `${image.alt} – ${dialog.dataset.openLabel}`;
    image.classList.add("dt-gallery-item");
    image.addEventListener("click", () => open(image));
    image.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open(image);
    });
  }

  track.addEventListener("scroll", () => {
    clearTimeout(state.settling);
    state.settling = setTimeout(() => {
      const position = Math.round(track.scrollLeft / track.clientWidth);
      if (!dialog.open || (state.target !== undefined && state.target !== position)) return;
      state.target = undefined;
      if (position !== state.current) mark(position);
    }, 80);
  });
  for (const type of ["pointerdown", "wheel", "touchstart"]) {
    track.addEventListener(type, () => (state.target = undefined), { passive: true });
  }
  // Drehen des Handys: beim selben Bild bleiben
  addEventListener("resize", () => dialog.open && goTo(state.current, "instant"));

  dialog.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    // Mit Alt, Strg oder ⌘ gehört die Taste dem Browser, etwa „Zurück“
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    goTo(state.current + step);
  });
  dialog.addEventListener("click", ({ target: clicked }) => {
    if (!(clicked instanceof Element)) return;
    const step = clicked.closest<HTMLElement>("[data-step]")?.dataset.step;
    if (step) goTo(state.current + Number(step));
    // Wer Text markiert und daneben loslässt, will nicht schließen
    else if (clicked.closest("button")) dialog.close();
    else if (!clicked.closest("figure > *, .dt-gallery-count") && !String(getSelection())) {
      dialog.close();
    }
  });
  // Zurück auf der Seite steht man bei dem Bild, das zuletzt groß war
  dialog.addEventListener("close", () => {
    // Nach Drehen des Handys steht an seiner Stelle die andere Fassung
    const last = state.shown[state.current];
    const visible = images.find((image) => image.parentElement === last?.parentElement && image.checkVisibility());
    (last?.checkVisibility() ? last : visible)?.focus();
    track.replaceChildren();
  });
};
