# @speicherstadt/auth-sicherheit

Sicherheitsbausteine für die Anmeldung, auf `Request` und `Headers`, also für Hono, TanStack Start und andere gleich. Keine Abhängigkeiten.

## Client-Adresse

Für Rate-Limits und Protokolle. `X-Forwarded-For` zählt nur, soweit vertraute Proxys es geschrieben haben; ein Client, der die App direkt erreicht, kann seine Adresse nicht vorgeben.

```ts
import { erzeugeClientIp } from "@speicherstadt/auth-sicherheit/client-ip";

const clientIp = erzeugeClientIp({ vertrauteProxys: ["172.16.0.0/12"] });
// in Bun: server.requestIP(request)?.address
const ip = clientIp(request.headers, gegenstelle);
```

Jede Adresse kommt in einer Schreibweise zurück (IPv6 nach RFC 5952, `::ffff:a.b.c.d` als IPv4), damit ein Client nicht mit einer anderen Schreibweise einen neuen Zähler bekommt.

## Anfragen fremder Seiten

```ts
import { erzeugeHerkunftspruefung } from "@speicherstadt/auth-sicherheit/herkunft";

const herkunft = erzeugeHerkunftspruefung({ erlaubt: ["https://app.example.de"] });
const ergebnis = herkunft(request);
if (!ergebnis.ok) return new Response("Anfrage von fremder Seite abgelehnt", { status: 403 });
```

Für schreibende Anfragen gilt nur `Sec-Fetch-Site: same-origin`, ohne den Header ein passender `Origin` oder `Referer`. Pfade, die sich nur mit Bearer-Token anmelden, nimmt die App vorher aus.

## API-Tokens

```ts
import { bearerToken, erzeugeApiToken, hashApiToken } from "@speicherstadt/auth-sicherheit/api-token";

const { token, hash, anzeige } = erzeugeApiToken("hb_"); // token nur einmal zeigen, hash speichern
const gegeben = bearerToken(request.headers, ["hb_"]); // null bei fehlendem oder fremdem Token
if (gegeben) suche(hashApiToken(gegeben));
```

## Einrichtungscode

```ts
import { erzeugeEinrichtungscode, pruefeEinrichtungscode } from "@speicherstadt/auth-sicherheit/einrichtungscode";

const code = process.env.SETUP_CODE || erzeugeEinrichtungscode(); // ins Log, solange es kein Konto gibt
pruefeEinrichtungscode(eingabe, code);
```

Die App hält den Code einmal je Prozess, nicht je Modul: Bundles, die dieselbe Datei getrennt laden, sähen sonst verschiedene Codes.
