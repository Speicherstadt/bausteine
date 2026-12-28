/**
 * Shiki kennt keine Caddyfiles; ohne Ersatz bleiben die Blöcke ohne Farben, und der Build warnt. Die Grammatik von nginx
 * sieht ihnen am ähnlichsten. Was ein Projekt selbst unter `starlight.expressiveCode` angibt, geht vor.
 */
import type { StarlightUserConfig } from "@astrojs/starlight/types";

type ExpressiveCode = StarlightUserConfig["expressiveCode"];

export const codeBlocks = (given: ExpressiveCode): ExpressiveCode => {
  if (given === false) return false;
  const options = typeof given === "object" ? given : {};
  if (options.shiki === false) return options;
  const shiki = typeof options.shiki === "object" ? options.shiki : {};
  return { ...options, shiki: { ...shiki, langAlias: { caddy: "nginx", caddyfile: "nginx", ...shiki.langAlias } } };
};
