import { type Nav, titles as titlesOf } from "@speicherstadt/docs";

export const languages = { de: "Deutsch" };

export const nav: Nav = [["index", "Start"], { label: "Betrieb", items: [["anleitung", "Anleitung"]] }];

export const titles = titlesOf(nav, Object.keys(languages));
