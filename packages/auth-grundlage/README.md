# @speicherstadt/auth-grundlage

Mindestwerte für [Better Auth](https://www.better-auth.com/), zusammengeführt aus Haben und Belegt. Die App schreibt ihre Konfiguration wie bisher und gibt sie durch `mitGrundlage`:

```ts
import { mitGrundlage, oidcKontoKennung } from "@speicherstadt/auth-grundlage";

export const auth = betterAuth(
  mitGrundlage(
    { baseURL, secret, database, emailAndPassword: { enabled: true }, plugins: [twoFactor(), passkey()] },
    { clientIpHeader: "x-app-client-ip" },
  ),
);
```

Vor `auth.handler` schreibt die App die geprüfte Client-Adresse in diesen Header und entfernt einen mitgeschickten Wert (`@speicherstadt/auth-sicherheit/client-ip`).

| Was | Wert |
|---|---|
| Passwort | 12 bis 128 Zeichen; eine App kann nur strenger sein |
| Rate-Limit | immer an, 20 Anfragen je Minute und Adresse; Codes des zweiten Faktors 5 je Minute statt 3 in 10 Sekunden |
| Client-Adresse | nur aus `clientIpHeader`, nie aus `X-Forwarded-For` |
| `/update-user`, `/change-email` | gesperrt (404): Änderungen am Konto laufen über die App, mit Akteur und Rollenprüfung |
| Konten beim Anbieter | keine Verknüpfung über die gleiche E-Mail, keine Tokens in der Datenbank oder im Cookie |
| Log | nur die erste Zeile einer Meldung, ohne SQL-Parameter und Tokens |

Eigene Werte der App bleiben, ebenso ihre Hooks; die Hooks für Konten laufen zuerst, danach entfernt das Paket die Tokens. Eine eigene Regel der App für einen Pfad ersetzt die des Pakets.

Für die Anmeldung über OpenID Connect bildet `oidcKontoKennung(issuer)` die Kennung des Kontos aus Issuer und `sub` (für `accountSubject` in `genericOAuth`); ohne `sub` lehnt Better Auth die Anmeldung ab.

`better-auth` ist eine Peer-Abhängigkeit, ab 1.7.14.
