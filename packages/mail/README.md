# @speicherstadt/mail

Mail without plaintext authentication, combined from Haben, Belegt, and Steuerzentrale. Zero dependencies: this package builds the options, while the app brings `nodemailer` and `imapflow`.

## SMTP

```ts
import nodemailer from "nodemailer";
import { smtpAccessFromUrl, smtpOptions } from "@speicherstadt/mail/smtp";

const access = smtpAccessFromUrl(env.MAIL_SMTP_URL, env.MAIL_SMTP_PASSWORD);
const transport = nodemailer.createTransport(smtpOptions(access));
```

| URL | Security | Port |
|---|---|---|
| `smtps://user@host` | Implicit TLS | 465 |
| `smtp://user@host` | STARTTLS, required | 587 |
| `smtp://host?tls=no` | None, only for a server on the local network | 25 |

Without these flags, `nodemailer` uses STARTTLS only when the server advertises it and otherwise authenticates in plaintext. A network attacker who strips `STARTTLS` from the EHLO response reads the password. With `smtpOptions`, `nodemailer` aborts before `AUTH`.

## IMAP

```ts
import { ImapFlow } from "imapflow";
import { imapOptions, supportsTargeted } from "@speicherstadt/mail/imap";

const client = new ImapFlow(imapOptions({ host, port: 143, security: "starttls", user, password }));
await client.connect();
if (!supportsTargeted(client.capabilities, "delete")) throw new Error("Server does not support targeted deletion (UIDPLUS)");
```

`supportsTargeted` prevents deleting or moving a message from expunging messages marked `\Deleted` by other mail clients.

## Raw message encoding

`headerValue(subject)` encodes a header value per RFC 2047 and strips line breaks; `base64Text(text)` encodes body text in 76-character lines. `errorText(error)` returns only the first line of an error message, without protocol commands or credentials.
