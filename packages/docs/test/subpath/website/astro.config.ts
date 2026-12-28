import { docsConfig } from "@speicherstadt/docs";
import { defineConfig } from "astro/config";
import { languages, nav } from "./src/nav.ts";

// Alles, was ein Projekt unter einem Unterpfad braucht; build.test.ts baut und prüft es
export default defineConfig(
  docsConfig({
    // Mit Schrägstrich am Ende, wie aus einer Variable der CI
    site: "https://example.org/projekt/",
    title: "Subpath",
    description: "A website below a path",
    languages,
    accent: { light: "#1d58d4", dark: "#7aa8ff", button: true },
    repo: "https://github.com/example/example",
    nav,
    files: ["*.png", "assets/**", "robots.txt"],
    pictures: ["*.png"],
    previewImage: "bild.png",
    shortLinks: true,
    llms: true,
    movedAnchors: { guide: { "früher-hier": "setup#setup" } },
    starlight: { customCss: ["../docs/assets/eigen.css"] },
  }),
);
