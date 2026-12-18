import { formatPruefwert } from "../pruefwert.ts";
import { abschnitt, type VerfahrensdokuAbschnitt } from "./modell.ts";

/**
 * Textbausteine für das, was dieses Paket selbst leistet: Audit-Log als Hash-Kette, Siegel, Sperren und Prüfung in
 * Postgres (sql/vorlage.ts), Prüfwert (pruefwert.ts), Dateispeicher (dateispeicher.ts) und Objektspeicher
 * (objektspeicher/), beide wahlweise verschlüsselt (schema.ts). Sie stehen nur für Zusagen, die der Code des Pakets
 * einhält; was eine App darüber hinaus tut, beschreibt sie selbst. Der Text zum Dokument gilt einer App, deren Siegel
 * über Dokumente gehen (sql/siegel.ts), nicht einer mit Siegeln über die Zeile.
 *
 * Quelle: GoBD, BMF-Schreiben vom 28.11.2019, Rz. 58 f. und 107 bis 112 (Unveränderbarkeit, Protokollierung), Rz. 60
 * (Nachweis der Kontrollen), Rz. 100 und 103 (Zugriffskontrollen, Schutz gegen unberechtigte Veränderung), Rz. 110
 * (Dateisystem allein genügt nicht), Rz. 134 (Kryptografie: Unterlagen entschlüsselt verfügbar); Rz. 131 und 133 in der
 * Fassung vom 14.07.2025 und Rz. 135 (verschlüsselt abgelegt ist keine Umwandlung des Formats, eine Auslegung).
 */

/** Was für Dateien im Dateisystem gilt, ob unter dem SHA-256 oder verschlüsselt unter einem Namen daraus */
const IM_DATEISYSTEM =
  "werden vollständig oder gar nicht geschrieben und beim Lesen gegen den Hash geprüft; eine Prüfung aller Dateien meldet fehlende und veränderte. Weil das Dateisystem allein keine Unveränderbarkeit gewährleistet (Rz. 110), steht der Hash im Datensatz in der Datenbank; eine geänderte Datei fällt beim Lesen und bei der Prüfung auf.";

export const KERN_TEXTE = {
  unveraenderbarkeit:
    "Die Unveränderbarkeit liegt in der Datenbank (PostgreSQL), nicht nur in der Anwendung: Trigger lehnen das Ändern und Löschen gesperrter Zeilen ab, ebenso das Leeren der Tabellen mit TRUNCATE. Das gilt für jeden Weg in die Datenbank, auch für einen Fehler im Programm oder SQL von Hand, solange niemand mit Rechten an der Datenbank die Trigger abschaltet (GoBD Rz. 108 und 110).",
  auditLog:
    "Jede Änderung an einer protokollierten Tabelle schreibt ein Trigger in das Änderungsprotokoll (Audit-Log): Tabelle, Zeile, Art der Änderung, alter und neuer Inhalt, Zeitpunkt und den Akteur, den die Anwendung für die Transaktion setzt. Spalten, die die Anwendung dabei ausnimmt (etwa verschlüsselte Geheimnisse), lässt er aus. Das Protokoll lässt sich nur ergänzen; Ändern, Löschen und Leeren lehnt die Datenbank ab (Rz. 59 und 111).",
  hashKette:
    "Jeder Eintrag im Protokoll trägt eine fortlaufende Nummer und den SHA-256 aus dem Hash seines Vorgängers und seinem eigenen Inhalt (Hash-Kette). Nummer und Hash des letzten Eintrags hält der Kopf der Kette, den nur das Protokoll selbst fortschreibt.",
  siegel:
    "Wird eine Zeile einer versiegelten Tabelle festgeschrieben, bei manchen Tabellen schon beim Einfügen, legt ein Trigger ein Siegel an: den SHA-256 über ihren Inhalt. Ab dann lehnt die Datenbank jede Änderung und das Löschen der Zeile ab. Siegel lassen sich nur ergänzen und stehen selbst im Protokoll (Rz. 58 und 107 bis 110).",
  dokument:
    "Versiegelt wird der Inhalt als Dokument: ein Text in fester Form mit einer Formatversion, den die Datenbank beim Festschreiben aus den Tabellen bildet und nur anhängbar ablegt; Binärdaten wie Dateien liegen dazu einmal unter ihrem SHA-256. Das Siegel ist der SHA-256 über diesen Text und lässt sich unabhängig vom heutigen Aufbau der Tabellen nachrechnen. Ein Abgleich vergleicht die Tabellen mit dem Dokument und meldet jede Abweichung. Ändert eine neue Version den Aufbau der Tabellen, bleiben Dokumente und Siegel, wie sie sind.",
  korrektur: "Eine Korrektur ist deshalb ein neuer Datensatz; der ursprüngliche Inhalt und die Tatsache der Korrektur bleiben erkennbar (Rz. 111).",
  pruefung:
    "Die Prüfung rechnet die Kette Eintrag für Eintrag nach, vergleicht den Kopf mit dem letzten Eintrag und jedes Siegel mit dem heutigen Inhalt seiner Zeile; sie meldet Lücken in der Nummerierung, falsche Verweise auf den Vorgänger und abweichende Inhalte. Die Kette verhindert keine Änderung durch jemanden, der die Datenbank selbst verändern kann; sie macht sie sichtbar (Rz. 60).",
  pruefungMitDokument:
    "Die Prüfung rechnet die Kette Eintrag für Eintrag nach, vergleicht den Kopf mit dem letzten Eintrag, rechnet jedes Siegel aus seinem Dokument nach und gleicht die Tabellen mit dem Dokument ab; sie meldet Lücken in der Nummerierung, falsche Verweise auf den Vorgänger, geänderte Dokumente und Tabellen, die vom Dokument abweichen. Die Kette verhindert keine Änderung durch jemanden, der die Datenbank selbst verändern kann; sie macht sie sichtbar (Rz. 60).",
  pruefwert:
    "Der Prüfwert ist Nummer und Hash des letzten Eintrags im Protokoll. Außerhalb des Servers aufbewahrt zeigt er später, ob das Protokoll bis zu diesem Eintrag nachträglich verändert wurde.",
  dateien: `Dateien liegen unter ihrem SHA-256, ${IM_DATEISYSTEM}`,
  /** Für verschlüsselte Dateien im Dateisystem: Der Name ist nicht der SHA-256, er ergibt sich aus ihm */
  dateienImDateisystem: `Dateien liegen im Dateisystem, jede unter einem Namen, der sich aus ihrem SHA-256 ergibt, ${IM_DATEISYSTEM}`,
  dateienObjektspeicher:
    "Dateien liegen in einem S3-kompatiblen Objektspeicher (Bucket), jede unter einem Namen, der sich aus ihrem SHA-256 ergibt. Die Anwendung schreibt ein Objekt nur, wenn unter seinem Namen keines unbeschädigt liegt, jedes vollständig oder gar nicht, und prüft es beim Lesen gegen den Hash; eine Prüfung aller Dateien meldet fehlende und veränderte. Ein Bucket gewährleistet ohne Object Lock so wenig Unveränderbarkeit wie ein Dateisystem (Rz. 110); deshalb steht der Hash im Datensatz in der Datenbank, und ein geändertes Objekt fällt beim Lesen und bei der Prüfung auf. Ob ältere Stände eines Objekts erhalten bleiben (Versionierung, Object Lock), legt die Einrichtung des Buckets fest.",
  dateienVerschluesselt:
    "Jede Datei verschlüsselt die Anwendung, bevor sie sie ablegt, unter einem Namen, der den Hash nicht verrät. Beim Lesen entschlüsselt sie und prüft den Hash des Inhalts; eine Datei, die sich nicht öffnen lässt, gilt als beschädigt. Die Verschlüsselung ist keine Umwandlung in ein anderes Format (Rz. 131, 133 und 135): Entschlüsselt gleicht jede Datei Byte für Byte der abgelegten, belegt durch ihren SHA-256 im Datensatz. Ohne den Schlüssel lassen sich die Dateien nicht lesen; damit sie entschlüsselt zur Verfügung stehen (Rz. 134), muss er so lange erhalten bleiben wie die Dateien (Ort unter „Ablage von Schlüsseln und Passwörtern“).",
} as const;

/** Wirksame Rechte der Datenbankanmeldung, mit der die Anwendung arbeitet, wie die App sie aus der Datenbank liest */
export interface DatenbankZugriff {
  anmeldung: string;
  /**
   * Die App hat ihre wirksamen Rechte geprüft und keine gefunden, mit denen sie Sperren, Protokoll oder Trigger umgehen
   * könnte: kein Eigentum an Tabellen, keine Superuser- oder Rollenrechte, kein Anlegen von Objekten oder Triggern, kein
   * Setzen von session_replication_role. datenbankRollenText sagt genau das zu; true nur, wenn die Prüfung das abdeckt.
   */
  eingeschraenkt: boolean;
  /** Was die Prüfung der Rechte gefunden hat, je ein Satz */
  probleme: string[];
}

export function datenbankRollenText(zugriff: DatenbankZugriff): string {
  if (zugriff.eingeschraenkt)
    return `Die Anwendung meldet sich bei der Datenbank als „${zugriff.anmeldung}“ an. Die Prüfung ihrer wirksamen Rechte fand keine, mit denen sie Sperren und Protokoll umgehen könnte: kein Eigentum an Tabellen, keine Superuser- oder Rollenrechte, kein Anlegen von Triggern oder anderen Objekten und kein Umschalten des Replikationsmodus. Tabellen und Trigger gehören einer anderen Rolle, mit der nur die Migrationen laufen (Rz. 100 und 103).`;
  return `Die Anwendung meldet sich bei der Datenbank als „${zugriff.anmeldung}“ an, mit mehr Rechten als nötig: ${zugriff.probleme.join(" ")} Die Sperren gelten für jede Änderung, die die Anwendung macht; mit diesen Rechten ließen sie sich aber abschalten. Getrennte Datenbankrollen für Anwendung und Migrationen sind noch einzurichten (Rz. 100 und 103).`;
}

export interface KernStand {
  /** Was die App versiegelt, in Worten, etwa „festgeschriebene Rechnungen“ */
  versiegelt: string[];
  /** Kopf der Kette bei Erstellung des Dokuments */
  pruefwert?: { seq: number; hash: string } | null;
  /** Zahl der Befunde der letzten Prüfung von Kette, Kopf und Siegeln, mit Dokumenten auch des Abgleichs; null, wenn keine gelaufen ist */
  befunde?: number | null;
  /** Die Siegel der App gehen über Dokumente mit Formatversion, die Prüfung gleicht die Tabellen damit ab (sql/siegel.ts) */
  dokumente?: boolean;
  /** Die App speichert Dateien mit dem Dateispeicher oder dem Objektspeicher des Pakets */
  dateien?: boolean;
  /** Mit `dateien`: Die Dateien liegen im Objektspeicher des Pakets (S3), nicht im Dateisystem */
  objektspeicher?: boolean;
  /**
   * Mit `dateien`: Der Speicher verschlüsselt jede Datei mit den Funktionen der App (`verschluesselung`); nur, wenn sie
   * wie im README verschlüsseln und den Hash im Namen verbergen
   */
  verschluesselt?: boolean;
  zugriff?: DatenbankZugriff | null;
}

function dateiTexte({ dateien, objektspeicher, verschluesselt }: KernStand): string[] {
  if (!dateien) return [];
  const ablage = objektspeicher ? KERN_TEXTE.dateienObjektspeicher : verschluesselt ? KERN_TEXTE.dateienImDateisystem : KERN_TEXTE.dateien;
  return [ablage, verschluesselt ? KERN_TEXTE.dateienVerschluesselt : ""];
}

/** Abschnitt zur Unveränderbarkeit aus den Textbausteinen und dem Stand der Instanz */
export function kernAbschnitt(titel: string, stand: KernStand): VerfahrensdokuAbschnitt {
  const pruefwert = stand.pruefwert ? `${KERN_TEXTE.pruefwert} Bei Erstellung dieses Dokuments: ${formatPruefwert(stand.pruefwert)}.` : KERN_TEXTE.pruefwert;
  const umfang = stand.dokumente ? "Kette, Kopf, Siegeln und Abgleich" : "Kette, Kopf und Siegeln";
  const befunde =
    stand.befunde === undefined || stand.befunde === null
      ? ""
      : stand.befunde === 0
        ? `Die letzte Prüfung von ${umfang} fand keine Befunde.`
        : `Die letzte Prüfung von ${umfang} fand ${stand.befunde === 1 ? "einen Befund" : `${stand.befunde} Befunde`}.`;
  return abschnitt(titel, {
    absaetze: [
      KERN_TEXTE.unveraenderbarkeit,
      KERN_TEXTE.auditLog,
      KERN_TEXTE.hashKette,
      `${KERN_TEXTE.siegel} ${KERN_TEXTE.korrektur}`,
      stand.dokumente ? KERN_TEXTE.dokument : "",
      stand.zugriff ? datenbankRollenText(stand.zugriff) : "",
      ...dateiTexte(stand),
      stand.dokumente ? KERN_TEXTE.pruefungMitDokument : KERN_TEXTE.pruefung,
      befunde,
      pruefwert,
    ],
    liste: stand.versiegelt.map((was) => `Versiegelt: ${was}`),
  });
}
