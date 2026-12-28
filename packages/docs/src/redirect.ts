import { escapeHtml, scriptJson } from "./text.ts";

/** Eine umgezogene Seite: schickt weiter (mit Anker), damit geteilte Links weiter gehen. Für einen Endpunkt in src/pages/. */
export const redirect = ({ site, title, target }: { site: string; title: string; target: string }) =>
  new Response(
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="robots" content="noindex">
    <title>${escapeHtml(title)}</title>
    <link rel="canonical" href="${escapeHtml(new URL(target, `${site.replace(/\/$/, "")}/`).href)}">
    <script>location.replace(${scriptJson(target)} + location.hash)</script>
    <meta http-equiv="refresh" content="0; url=${escapeHtml(target)}">
  </head>
  <body>
    <a href="${escapeHtml(target)}">${escapeHtml(title)}</a>
  </body>
</html>
`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
