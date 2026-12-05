# Bausteine

Gemeinsame Pakete der Apps der Speicherstadt. Code, den mehrere Apps brauchen, entsteht hier einmal, statt in jeder App neu.

| Paket | Inhalt |
| --- | --- |
| [`auth-sicherheit`](packages/auth-sicherheit) | Client-Adresse hinter vertrauten Proxys, Schutz vor Anfragen fremder Seiten, API-Tokens, Einrichtungscode |
| [`auth-grundlage`](packages/auth-grundlage) | Mindestwerte für Better Auth: Rate-Limits, Passwortlänge, gesperrte Kontopfade, keine Tokens der Anbieter, OIDC-Konto aus Issuer und sub |
| [`mail`](packages/mail) | SMTP und IMAP mit TLS-Pflicht, SMTP-Zugang aus einer URL, gezieltes Löschen per IMAP, RFC 2047 und Base64 |

Was als Nächstes kommt und in welche Apps: [PLAN.md](PLAN.md).

## Einbinden

Die Pakete liegen nicht auf npm, sondern als Datei an den Releases dieses Repos. Jeder Merge auf `main` veröffentlicht die
geänderten Pakete (`.github/workflows/release.yml`). Die Version besteht aus Haupt- und Nebenversion aus der `package.json`
des Pakets und der Laufnummer des Workflows.

```bash
bun add https://github.com/Speicherstadt/bausteine/releases/download/auth-sicherheit-v0.1.12/auth-sicherheit.tgz
```

`bun.lock` hält den Hash der Datei fest. Die Pakete enthalten TypeScript-Quellen, für Bun und Bundler wie Vite.

## Ein Paket zusammen mit einer App ändern

Dieses Repo neben die App klonen und das Paket von dort einbinden:

```bash
bun add file:../bausteine/packages/auth-sicherheit
```

Zuerst den Pull Request hier mergen, dann in der App die URL des neuen Releases eintragen. Ein `file:`-Pfad gehört nie auf `main` einer App.

## Mitarbeiten

```bash
bun install
```

```bash
bun run lint && bun run typecheck && bun run test
```

Eine Änderung, die bestehende Nutzung bricht, erhöht die Nebenversion in der `package.json` des Pakets (`0.1.0` → `0.2.0`).

## Lizenz

AGPL-3.0-only, siehe [LICENSE](LICENSE).
