/**
 * Am Handy: Der Link „Doku“ steht im Kopf, wenn neben ihm der Name der Website ganz bleibt, sonst oben im Menü
 * (styles/docs-link.css). Steht so, wie sie ist, auch als Skript in der Seite (components/Sidebar.astro): Sie darf
 * nichts außer ihren Argumenten benutzen.
 */
export const fitDocsLink = (root: HTMLElement) => {
  const title = root.querySelector<HTMLElement>("header .title-wrapper");
  const row = title?.parentElement;
  if (!title || !row) return;
  root.classList.add("dt-docs-fits");
  // Ohne Nachgeben ist der Name so breit, wie er ist: Dann läuft die Zeile über, wenn es zu eng wird
  title.style.flexShrink = "0";
  const fits = row.scrollWidth <= row.clientWidth;
  title.style.flexShrink = "";
  root.classList.toggle("dt-docs-fits", fits);
};
