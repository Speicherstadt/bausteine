# @speicherstadt/mail

Mail ohne Anmeldung im Klartext, zusammengeführt aus Haben, Belegt und der Steuerzentrale. Keine Abhängigkeiten: Das Paket baut die Optionen, nodemailer und imapflow bringt die App selbst mit.

## SMTP

```ts
import nodemailer from "nodemailer";
import { smtpOptionen, smtpZugangAusUrl } from "@speicherstadt/mail/smtp";

const zugang = smtpZugangAusUrl(env.MAIL_SMTP_URL, env.MAIL_SMTP_PASSWORT);
const transport = nodemailer.createTransport(smtpOptionen(zugang));
```

| URL | Sicherheit | Port |
|---|---|---|
| `smtps://benutzer@host` | TLS von Anfang an | 465 |
| `smtp://benutzer@host` | STARTTLS, Pflicht | 587 |
| `smtp://host?tls=nein` | keine, nur für einen Server im eigenen Netz | 25 |

Ohne die Schalter nimmt nodemailer STARTTLS nur, wenn der Server es anbietet, und meldet sich sonst im Klartext an. Wer auf dem Netzweg „STARTTLS“ aus der Antwort streicht, liest das Passwort mit. Mit `smtpOptionen` bricht nodemailer vorher ab.

## IMAP

```ts
import { ImapFlow } from "imapflow";
import { gezieltMoeglich, imapOptionen } from "@speicherstadt/mail/imap";

const client = new ImapFlow(imapOptionen({ host, port: 143, sicherheit: "starttls", benutzer, passwort }));
await client.connect();
if (!gezieltMoeglich(client.capabilities, "loeschen")) throw new Error("Server kann nicht gezielt löschen (UIDPLUS)");
```

`gezieltMoeglich` verhindert, dass ein Löschen oder Verschieben auch Mails anderer Programme entfernt, die als gelöscht markiert sind.

## Selbst zusammengesetzte Mails

`kopfwert(betreff)` kodiert eine Kopfzeile nach RFC 2047 und entfernt Zeilenumbrüche, `base64Text(text)` kodiert den Text in Zeilen zu 76 Zeichen. `fehlerText(fehler)` gibt nur die erste Zeile einer Fehlermeldung weiter, ohne Befehle und Zugangsdaten.
