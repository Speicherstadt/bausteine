/**
 * Liest die wenigen Werte, die der Objektspeicher aus den XML-Antworten von S3 braucht. Kein XML-Parser: Die Antworten
 * sind flach, ihre Elemente haben keine Attribute, die zählen, und Text steht nur mit den fünf Entitäten und
 * Zeichenreferenzen darin (S3 API Reference, ListObjectsV2, GetBucketVersioning, Error Responses).
 */

const ENTITAETEN: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function entschluesselnXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_ganz, name: string) => {
    if (name.startsWith("#x")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return ENTITAETEN[name] ?? "";
  });
}

/** Alle Abschnitte `<name>…</name>` (oder `<name xmlns="…">…</name>`), ohne die Tags, in der Reihenfolge des Texts */
export function xmlAbschnitte(text: string, name: string): string[] {
  const muster = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "g");
  return [...text.matchAll(muster)].map((treffer) => treffer[1] ?? "");
}

/** Der Text des ersten Elements `name`, entschlüsselt; fehlt es, `undefined` */
export function xmlWert(text: string, name: string): string | undefined {
  const [abschnitt] = xmlAbschnitte(text, name);
  return abschnitt === undefined ? undefined : entschluesselnXml(abschnitt);
}
