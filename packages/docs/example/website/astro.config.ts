import { docsConfig } from "@speicherstadt/docs";
import { defineConfig } from "astro/config";
import { languages, nav } from "./src/nav.ts";

export default defineConfig(
  docsConfig({
    site: "https://example.org",
    title: "Beispiel",
    description: "Eine Doku-Website mit einer Sprache",
    languages,
    accent: { light: "#1f6f5c", dark: "#4fb894" },
    repo: "https://github.com/example/beispiel",
    nav,
    // Mit Absicht: build.test.ts prüft, dass die Angaben das <script> nicht beenden
    structuredData: { de: { "@type": "WebSite", name: "Beispiel </script><script>alert(1)</script>" } },
    previewImage: "screenshots/uebersicht.png",
    footer: {
      claim: "Die kleinste Website mit diesem Paket.",
      columns: [{ title: "Lesen", links: [{ label: "Anleitung", href: "/anleitung.html" }] }],
      legal: { text: "© Beispiel", links: [{ label: "Impressum", href: "https://example.org/anleitung.html" }] },
    },
  }),
);
