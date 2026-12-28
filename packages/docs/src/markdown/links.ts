/**
 * Adressen aus den Quellen: `seite.md` zeigt auf die gebaute Seite, ein Bild in docs/ liegt an der
 * Wurzel der Website, und was mit / beginnt, unter deren Unterpfad. Das gilt für Markdown und für rohes HTML.
 */

export type Page = {
  /** Ordner der Seite in docs/, ohne Sprache: "" oder etwa "adr" */
  dir: string;
  /** adr/index.md wird als adr.html ausgeliefert, ihre relativen Links brauchen den Ordner davor */
  index: boolean;
  /** Unterpfad der Website, etwa "/stellwerk"; kommt vor Bilder an der Wurzel */
  base: string;
};

const TOP: Page = { dir: "", index: false, base: "" };

/** https:…, //host, /pfad und #anker */
const isAbsolute = (url: string) => /^([a-z][a-z+.-]*:|\/|#)/i.test(url);

/** Pfad in docs/ ohne ./ und ../; über docs/ hinaus geht es nicht */
const resolve = (dir: string, path: string) => {
  const done: string[] = [];
  for (const part of `${dir}/${path}`.split("/")) {
    if (part === "..") done.pop();
    else if (part && part !== ".") done.push(part);
  }
  return done.join("/");
};

/** Die Teile vor `?` und `#`, und der Rest */
const splitUrl = (url: string): [string, string] => {
  const at = url.search(/[?#]/);
  return at === -1 ? [url, ""] : [url.slice(0, at), url.slice(at)];
};

/** /demo/, aber nicht //fremd.example */
const fromRoot = (url: string) => url.startsWith("/") && !url.startsWith("//");

export const pageUrl = (url: string, page: Page = TOP) => {
  // Die Wurzel ist die der Website, unter einem Unterpfad also darunter
  if (fromRoot(url)) return page.base + url;
  if (isAbsolute(url)) return url;
  const [path, rest] = splitUrl(url);
  if (!path) return url;
  const target = path.replace(/\.md$/, ".html");
  if (!page.index || !page.dir) return target + rest;
  // Aus Sicht von dir/index.md auflösen, ausgehend vom Ordner über dir
  const parent = page.dir.split("/").slice(0, -1).join("/");
  const resolved = resolve(page.dir, target);
  return (parent && resolved.startsWith(`${parent}/`) ? resolved.slice(parent.length + 1) : resolved) + rest;
};

export const imageUrl = (url: string, page: Page = TOP) => {
  if (fromRoot(url)) return page.base + url;
  if (isAbsolute(url)) return url;
  const [path, rest] = splitUrl(url);
  return path ? `${page.base}/${resolve(page.dir, path)}${rest}` : url;
};

/** Kommentare, Skripte und Stile bleiben; sonst die Tags mit Adressen */
const TAGS =
  /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>|<(img|source|video|a)((?:\s+[^\s"'=<>`/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?|\s*\/(?!>))*)(\s*\/?>)/gi;
const ATTRIBUTE = /(\s+)(src|srcset|poster|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

const rewrite = (tag: string, name: string, value: string, page: Page) => {
  if (name === "href") return tag === "a" && (fromRoot(value) || /\.md([?#]|$)/.test(value)) ? pageUrl(value, page) : value;
  if (tag === "a") return value;
  if (name !== "srcset") return imageUrl(value, page);
  // Mehrere Adressen mit Breite oder Dichte; data:-Adressen enthalten selbst Kommas
  return value.startsWith("data:")
    ? value
    : value
        .split(",")
        .map((entry) => entry.trim().replace(/^\S+/, (url) => imageUrl(url, page)))
        .join(", ");
};

export const rewriteHtml = (html: string, page: Page) =>
  html.replace(TAGS, (whole, _raw: string | undefined, tag: string | undefined, attributes = "", close = "") => {
    if (!tag) return whole;
    const changed = (attributes as string).replace(ATTRIBUTE, (all, space: string, name: string, double?: string, single?: string, bare?: string) => {
      const value = double ?? single ?? bare ?? "";
      const next = rewrite(tag.toLowerCase(), name.toLowerCase(), value, page);
      return next === value ? all : `${space}${name}="${next.replaceAll('"', "&quot;")}"`;
    });
    return `<${tag}${changed}${close}`;
  });
