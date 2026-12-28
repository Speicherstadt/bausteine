/**
 * Eine Ersatzseite (/de/mail.html) zeigt den Text der ersten Sprache einen Ordner tiefer. Was dort mit HTML relativ
 * eingebunden ist (Skript, Stil, Bild, Video), muss deshalb eine Ebene höher gesucht werden; Links auf Seiten bleiben in
 * der Sprache.
 */
const ATTRIBUTES = {
  "script[src]": "src",
  'link[rel="stylesheet"]': "href",
  "img[src]": "src",
  "source[src]": "src",
  "video[src]": "src",
  "video[poster]": "poster",
};

const up = (url: string) => (/^([a-z][a-z+.-]*:|\/|#)/i.test(url) ? url : `../${url}`);

export const fromFallback = (html: string) => {
  const rewriter = new HTMLRewriter().on("source[srcset]", {
    element(element) {
      const entries = (element.getAttribute("srcset") ?? "").split(",").map((entry) => up(entry.trim()));
      element.setAttribute("srcset", entries.join(", "));
    },
  });
  for (const [selector, name] of Object.entries(ATTRIBUTES)) {
    rewriter.on(selector, {
      element(element) {
        element.setAttribute(name, up(element.getAttribute(name) ?? ""));
      },
    });
  }
  return rewriter.transform(new Response(html)).text();
};
