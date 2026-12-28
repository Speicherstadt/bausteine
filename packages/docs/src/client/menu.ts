/** Zu gehen die Menüs im Kopf auch mit Escape, einem Klick daneben, beim Verlassen mit Fokus oder Seite */
export const setUpMenus = () => {
  for (const menu of document.querySelectorAll<HTMLDetailsElement>("details.dt-menu")) {
    const close = () => menu.removeAttribute("open");
    // Sonst käme es mit „Zurück“ offen aus dem Zwischenspeicher
    addEventListener("pagehide", close);
    document.addEventListener("click", ({ target }) => {
      if (!(target instanceof Node && menu.contains(target))) close();
    });
    menu.addEventListener("focusout", ({ relatedTarget }) => {
      if (relatedTarget instanceof Node && !menu.contains(relatedTarget)) close();
    });
    // Am Dokument: Safari gibt dem Knopf beim Klick keinen Fokus
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !menu.open) return;
      // Am Handy ginge sonst das ganze Seitenmenü zu
      event.preventDefault();
      close();
      menu.querySelector("summary")?.focus();
    });
  }
};
