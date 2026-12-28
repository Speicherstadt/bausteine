import { docsConfig } from "@speicherstadt/docs";
import { defineConfig } from "astro/config";
import { languages, nav } from "./src/nav.ts";

export default defineConfig(
  docsConfig({
    site: "https://example.org",
    title: "Example",
    description: "A website in two languages",
    languages,
    accent: { light: "#1d58d4", dark: "#7aa8ff" },
    repo: "https://github.com/example/example",
    nav,
    pictures: "pictures/*.png",
    previewImage: "pictures/a.png",
  }),
);
