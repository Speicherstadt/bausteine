import { defineCollection } from "astro:content";
import { docsLoader, pageSchema } from "@speicherstadt/docs/content";
import { titles } from "./nav.ts";

export const collections = {
  docs: defineCollection({ loader: docsLoader({ titles, pattern: ["*.md", "adr/*.md", "de/*.md"] }), schema: pageSchema }),
};
