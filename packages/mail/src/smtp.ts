/*
 * SMTP mit TLS-Pflicht. nodemailer nimmt STARTTLS sonst nur, wenn der Server es anbietet, und meldet sich andernfalls im
 * Klartext an: Wer auf dem Netzweg „STARTTLS“ aus der Antwort des Servers streicht, liest das Passwort mit (RFC 3207,
 * Abschnitt 6). requireTLS bricht dann vor AUTH ab. Zusammengeführt aus Belegt (URL, Zeitlimits) und Haben.
 */
import { type MailZugang, type Sicherheit, type Zeitlimits, zeitlimits } from "./zugang.ts";

const STANDARDPORT: Record<Sicherheit, number> = { tls: 465, starttls: 587, keine: 25 };

/**
 * Zugang aus einer URL wie in Belegt und soll: `smtps://benutzer@host` (TLS, 465), `smtp://benutzer@host` (STARTTLS, 587),
 * `smtp://host?tls=nein` ohne Verschlüsselung. Das Passwort kommt besser getrennt aus der Umgebung als aus der URL.
 */
export function smtpZugangAusUrl(url: string, passwort?: string): MailZugang {
  const adresse = new URL(url);
  if (adresse.protocol !== "smtp:" && adresse.protocol !== "smtps:") throw new Error(`Keine SMTP-Adresse: ${adresse.protocol}`);
  const tlsNein = adresse.searchParams.get("tls") === "nein";
  if (tlsNein && adresse.protocol === "smtps:") throw new Error("smtps:// verschlüsselt immer, ?tls=nein passt nicht dazu");
  const sicherheit: Sicherheit = adresse.protocol === "smtps:" ? "tls" : tlsNein ? "keine" : "starttls";
  const benutzer = adresse.username ? decodeURIComponent(adresse.username) : undefined;
  return {
    host: adresse.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: Number(adresse.port) || STANDARDPORT[sicherheit],
    sicherheit,
    ...(benutzer ? { benutzer, passwort: passwort ?? decodeURIComponent(adresse.password) } : {}),
  };
}

/** Optionen für nodemailer.createTransport */
export function smtpOptionen(zugang: MailZugang, grenzen?: Zeitlimits) {
  const { verbindenMs, leitungMs } = zeitlimits(grenzen);
  const { host, port, sicherheit, benutzer, passwort, accessToken } = zugang;
  return {
    host,
    port,
    secure: sicherheit === "tls",
    requireTLS: sicherheit === "starttls",
    ignoreTLS: sicherheit === "keine",
    ...(benutzer ? { auth: accessToken ? { type: "OAuth2" as const, user: benutzer, accessToken } : { user: benutzer, pass: passwort ?? "" } } : {}),
    connectionTimeout: verbindenMs,
    greetingTimeout: verbindenMs,
    socketTimeout: leitungMs,
    logger: false,
  };
}
