import { type Nav, titles as titlesOf } from "@speicherstadt/docs";

export const nav: Nav = [["index", "Start"], { label: "Betrieb", items: [["anleitung", "Anleitung"]] }];

export const titles = titlesOf(nav);
