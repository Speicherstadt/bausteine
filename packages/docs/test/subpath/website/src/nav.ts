import { type Nav, titles as titlesOf } from "@speicherstadt/docs";

export const languages = { en: "English", de: "Deutsch" };

export const nav: Nav = [
  ["index", "Home", "Startseite"],
  {
    label: ["Operations", "Betrieb"],
    items: [
      ["guide", "Guide", "Anleitung"],
      ["setup", "Setup", "Einrichtung"],
    ],
  },
];

export const titles = titlesOf(nav, Object.keys(languages));
