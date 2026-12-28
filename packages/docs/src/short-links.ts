/**
 * /api/ führt auf api.html (Option `shortLinks`): Browser ergänzen den Schrägstrich gern aus dem Verlauf, und ein
 * Server ohne Regeln, etwa GitHub Pages, antwortet dort sonst mit 404.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { escapeHtml, scriptJson } from "./text.ts";

/** Schickt sofort auf `target` (relativ) weiter, der Anker bleibt */
export const shortLinkPage = (target: string, lang: string) => {
  const href = escapeHtml(target);
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<title>${escapeHtml(target.replace("../", ""))}</title>
<script>location.replace(${scriptJson(target)} + location.hash)</script>
<meta http-equiv="refresh" content="0; url=${href}">
</head>
<body><a href="${href}">${href}</a></body>
</html>
`;
};

/**
 * Legt für jede gebaute Seite die Weiterleitung im Ordner gleichen Namens an. Ein vorhandener Ordner bekommt sie nur,
 * wenn Unterseiten darin liegen (adr.html neben adr/decision.html) und noch keine index.html.
 */
export const addShortLinks = async (dist: string) => {
  const pages = await Array.fromAsync(new Bun.Glob("**/*.html").scan({ cwd: dist, onlyFiles: true }));
  const names = pages
    .sort()
    .filter((page) => !["index.html", "404.html"].includes(basename(page)))
    .map((page) => page.slice(0, -".html".length))
    .filter((name) => !existsSync(join(dist, name)) || (!existsSync(join(dist, name, "index.html")) && pages.some((page) => page.startsWith(`${name}/`))));
  await Promise.all(
    names.map(async (name) => {
      const lang = /<html[^>]*\slang="([^"]*)"/.exec(await readFile(join(dist, `${name}.html`), "utf-8"))?.[1] ?? "";
      await mkdir(join(dist, name), { recursive: true });
      await writeFile(join(dist, name, "index.html"), shortLinkPage(`../${basename(name)}.html`, lang));
    }),
  );
  return names;
};
