/**
 * Aus den Blöcken eines `=== "Titel"` wird eine Tab-Leiste. Ohne dieses Skript stehen alle Inhalte
 * mit ihren Titeln untereinander; Starlights Tabs sind Astro-Bausteine und gehen nur in MDX.
 */
import { nextTab } from "./tab-keys.ts";

const setUp = (group: HTMLElement, number: number) => {
  const list = Object.assign(document.createElement("div"), { className: "dt-tablist not-content", role: "tablist" });
  const tabs = [...group.querySelectorAll<HTMLElement>(":scope > .dt-tab")].map((panel, index) => {
    const title = panel.querySelector<HTMLElement>(":scope > .dt-tab-title");
    const tab = Object.assign(document.createElement("button"), { type: "button", role: "tab", id: `dt-tab-${number}-${index}` });
    tab.append(...[...(title?.childNodes ?? [])].map((node) => node.cloneNode(true)));
    // Ein Link in einem Knopf geht nicht
    for (const link of tab.querySelectorAll("a")) link.replaceWith(...link.childNodes);
    if (title) title.hidden = true;
    panel.id ||= `dt-tabpanel-${number}-${index}`;
    panel.role = "tabpanel";
    panel.tabIndex = 0;
    panel.setAttribute("aria-labelledby", tab.id);
    tab.setAttribute("aria-controls", panel.id);
    return { tab, panel };
  });

  const select = (chosen: number) =>
    tabs.forEach(({ tab, panel }, index) => {
      tab.ariaSelected = String(index === chosen);
      tab.tabIndex = index === chosen ? 0 : -1;
      panel.hidden = index !== chosen;
    });

  tabs.forEach(({ tab }, index) => {
    tab.addEventListener("click", () => select(index));
    tab.addEventListener("keydown", (event) => {
      const next = nextTab(event.key, index, tabs.length);
      if (next === undefined) return;
      event.preventDefault();
      select(next);
      tabs[next]?.tab.focus();
    });
  });
  list.append(...tabs.map(({ tab }) => tab));
  group.prepend(list);
  select(0);
  // Ein Anker in einem verborgenen Tab öffnet ihn
  return (target: Element) => {
    const index = tabs.findIndex(({ panel }) => panel.contains(target));
    if (index !== -1) select(index);
    return index !== -1;
  };
};

const reveals = [...document.querySelectorAll<HTMLElement>(".dt-tabs")].map(setUp);

/** Ein kaputter Anker wie #% trifft nichts und darf die übrigen Skripte der Seite nicht anhalten */
const anchor = () => {
  try {
    return decodeURIComponent(location.hash.slice(1));
  } catch {
    return "";
  }
};

const showTarget = () => {
  const target = document.getElementById(anchor());
  if (target && reveals.filter((reveal) => reveal(target)).length) target.scrollIntoView();
};

addEventListener("hashchange", showTarget);
showTarget();
