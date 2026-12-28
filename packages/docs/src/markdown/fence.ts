/** Codeblöcke in der Quelle erkennen: Darin wird nichts übersetzt. */
const FENCE = /^ *(`{3,}|~{3,})/;

/** Der offene Codeblock nach dieser Zeile, "" außerhalb. */
export const fenceAfter = (line: string, fence: string) => {
  const marker = line.match(FENCE)?.[1];
  if (!marker) return fence;
  if (!fence) return marker;
  return marker.startsWith(fence) && line.trim() === marker ? "" : fence;
};
