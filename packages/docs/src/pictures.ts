/**
 * Die Bilder aus docs/ (Option `pictures`) als WebP in passenden Breiten (Astro, sharp). Die PNG bleiben
 * die Quelle und unter ihrer Adresse erreichbar (README, Vorschaubilder). Ein Anker wie #only-dark
 * bleibt am src hängen, daran hängt das CSS.
 */
import { getImage } from "astro:assets";
import { site } from "virtual:docs-theme";
import { pictures } from "virtual:docs-theme/pictures";
import { siteOf } from "./languages.ts";

const { base } = siteOf(site);

/** Wie breit ein Bild höchstens dasteht, nach dem CSS in styles/showcase.css */
const sizesFor = (image: ImageMetadata, wide: boolean) => {
  if (image.height > image.width) return "(min-width: 30rem) 21.2rem, 90vw";
  // Das Bild oben und das große darunter gehen über die ganze Breite
  const widest = wide ? "90rem" : "50rem";
  return `(min-width: 60em) ${widest}, 100vw`;
};

const optimize = async (img: HTMLRewriterTypes.Element, wide: boolean) => {
  const [src = "", anchor] = (img.getAttribute("src") ?? "").split("#");
  // Unter einem Unterpfad steht er schon davor oder auch nicht; `pictures` kennt die Adressen ohne ihn
  const url = base && src.startsWith(`${base}/`) ? src.slice(base.length) : src;
  const source = pictures.get(url);
  if (!source) return;
  // Welches Bild hinter dem WebP steckt: daran erkennt check.ts die Sprache
  img.setAttribute("data-original", url);
  // Ein kleineres width="260" im Markdown: so breit steht das Bild da. Die eigene Breite dort hält
  // nur den Platz frei.
  const declared = Number(img.getAttribute("width")) || source.width;
  const shown = declared < source.width ? declared : undefined;
  const steps = shown ? [shown, shown * 2] : source.height > source.width ? [390, source.width] : [720, 1080, source.width];
  const image = await getImage({
    src: source,
    format: "webp",
    widths: steps.filter((width) => width <= source.width),
  });
  const width = declared;
  img.setAttribute("src", anchor ? `${image.src}#${anchor}` : image.src);
  img.setAttribute("srcset", image.srcSet.attribute);
  img.setAttribute("sizes", shown ? `${shown}px` : sizesFor(source, wide));
  img.setAttribute("width", String(width));
  img.setAttribute("height", String(Math.round((source.height * width) / source.width)));
};

/**
 * Alle Bilder außer dem ersten laden erst, wenn sie in Sicht kommen. Das Bild oben nie: Es steht in
 * drei Fassungen da (hell, dunkel, Handy), und zu sehen ist oft nicht die erste.
 */
export const optimizeImages = (html: string, fullWidth: boolean) => {
  const seen: string[] = [];
  let hero = false;
  return new HTMLRewriter()
    .on(".showcase-shot--hero", {
      element(shot) {
        hero = true;
        shot.onEndTag(() => {
          hero = false;
        });
      },
    })
    .on("img", {
      async element(img) {
        const cover = img.getAttribute("class")?.includes("showcase-cover");
        if (seen.push(img.getAttribute("src") ?? "") > 1 && !cover) {
          img.setAttribute("loading", "lazy");
        }
        // Neben dem Menü (ohne `hide: [navigation]`) ist auch das große Bild nur so breit wie der Text
        await optimize(img, fullWidth && (hero || (cover ?? false)));
      },
    })
    .transform(new Response(html))
    .text();
};
