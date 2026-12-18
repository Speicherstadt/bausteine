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

/**
 * Alle Abschnitte `<name>…</name>` (oder `<name xmlns="…">…</name>`), ohne die Tags, in der Reihenfolge des Texts. Mit
 * `indexOf` statt eines regulären Ausdrucks: Der braucht bei vielen offenen Tags ohne Ende quadratisch Zeit, und eine
 * Antwort des Dienstes von 300 KB hielte den Prozess Sekunden an. Fehlt ein Ende, ist der Rest kein Abschnitt.
 */
export function xmlAbschnitte(text: string, name: string): string[] {
  const auf = `<${name}`;
  const zu = `</${name}>`;
  const abschnitte: string[] = [];
  for (let ab = text.indexOf(auf); ab >= 0; ) {
    const nach = ab + auf.length;
    // <name> oder <name …>, nicht <nameLaenger>
    if (text[nach] !== ">" && !/\s/.test(text[nach] ?? "")) {
      ab = text.indexOf(auf, nach);
      continue;
    }
    const kopfEnde = text.indexOf(">", nach);
    const ende = kopfEnde < 0 ? -1 : text.indexOf(zu, kopfEnde + 1);
    if (ende < 0) break;
    abschnitte.push(text.slice(kopfEnde + 1, ende));
    ab = text.indexOf(auf, ende + zu.length);
  }
  return abschnitte;
}

/** Der Text des ersten Elements `name`, entschlüsselt; fehlt es, `undefined` */
export function xmlWert(text: string, name: string): string | undefined {
  const [abschnitt] = xmlAbschnitte(text, name);
  return abschnitt === undefined ? undefined : entschluesselnXml(abschnitt);
}
