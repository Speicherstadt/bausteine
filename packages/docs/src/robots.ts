/**
 * robots.txt für Websites ohne eigene (public/robots.txt, `files` oder src/pages/): alles erlaubt, mit der Adresse der
 * Sitemap. Suchmaschinen lesen sie nur an der Wurzel einer Domain (https://www.rfc-editor.org/rfc/rfc9309#section-2.3).
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export const robotsText = (site: string) => `User-agent: *\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n`;

/** Nach dem Build: Was das Projekt selbst mitbringt, liegt dann schon da und bleibt */
export const addRobots = async (dist: string, site: string) => {
  await writeFile(join(dist, "robots.txt"), robotsText(site), { flag: "wx" }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
};
