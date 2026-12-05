/*
 * IMAP mit TLS-Pflicht und gezieltem Löschen, aus Haben und Belegt. imapflow nimmt STARTTLS ohne doSTARTTLS nur, wenn
 * der Server es anbietet, und meldet sich sonst im Klartext an; mit doSTARTTLS: true bricht es ab.
 */
import { type MailZugang, type Zeitlimits, zeitlimits } from "./zugang.ts";

/** Optionen für new ImapFlow() */
export function imapOptionen(zugang: MailZugang, grenzen?: Zeitlimits) {
  const { verbindenMs, leitungMs } = zeitlimits(grenzen);
  const { host, port, sicherheit, benutzer = "", passwort, accessToken } = zugang;
  return {
    host,
    port,
    secure: sicherheit === "tls",
    // Mit secure: true darf doSTARTTLS nicht gesetzt sein (imapflow: „Misconfiguration“)
    ...(sicherheit === "tls" ? {} : { doSTARTTLS: sicherheit === "starttls" }),
    auth: accessToken ? { user: benutzer, accessToken } : { user: benutzer, pass: passwort ?? "" },
    connectionTimeout: verbindenMs,
    greetingTimeout: verbindenMs,
    socketTimeout: leitungMs,
    logger: false as const,
  };
}

/**
 * Ob der Server nur diese eine Mail löschen oder verschieben kann. Ohne UIDPLUS (UID EXPUNGE, RFC 4315) entfernt EXPUNGE
 * jede als \Deleted markierte Mail im Ordner, auch die anderer Mailprogramme; verschieben geht auch mit MOVE (RFC 6851),
 * sonst macht imapflow COPY und EXPUNGE daraus.
 */
export function gezieltMoeglich(faehigkeiten: { has(name: string): boolean }, aktion: "loeschen" | "verschieben"): boolean {
  return faehigkeiten.has("UIDPLUS") || (aktion === "verschieben" && faehigkeiten.has("MOVE"));
}
