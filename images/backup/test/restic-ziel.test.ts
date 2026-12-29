import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// Übernommen aus haben-backup (Speicherstadt/haben, deploy/backup/restic-ziel.test.ts, Stand 6778bfa), ohne den Vergleich
// mit der App; dazu die Fälle, die erst mit echtem rclone auffielen.
const DIR = fileURLToPath(new URL("../bin/", import.meta.url));

/** Das eingestellte Ziel durch target_without_credentials, wie Log und Statusdatei es nennen */
function targetWithoutCredentials(repository: string) {
  const r = spawnSync("bash", ["-c", `source "${join(DIR, "restic-ziel.sh")}" && target_without_credentials`], {
    encoding: "utf8",
    env: { ...process.env, RESTIC_REPOSITORY: repository },
  });
  expect(r.stderr).toBe("");
  return r.stdout.replace(/\n$/, "");
}

/** Eine Zeile durch message_without_credentials aus restic-ziel.sh, wie status.sh und die Läufe sie aufrufen */
function messageWithoutCredentials(text: string, repository = "") {
  const r = spawnSync("bash", ["-c", `source "${join(DIR, "restic-ziel.sh")}" && message_without_credentials`], {
    input: `${text}\n`,
    encoding: "utf8",
    env: { ...process.env, RESTIC_REPOSITORY: repository },
  });
  expect(r.stderr).toBe("");
  return r.stdout.replace(/\n$/, "");
}

/** Meldungen von restic und Go, wie sie in der Statusdatei und im Log landen */
const MELDUNGEN: [string, string][] = [
  ["rest:https://nutzer:ge@heim@backup.example:8000/app", "rest:https://backup.example:8000/app"],
  ["rest:https://nutzer:ab/cd+ef@backup.example/app", "rest:https://backup.example/app"],
  ["rest:https://nutzer:geheim@backup.example/app?x@y", "rest:https://backup.example/app?x@y"],
  ["rest:https://nutzer@example.com:ab/cd@backup.example/app", "rest:https://backup.example/app"],
  ["sftp://nutzer:ab/cd@backup.example:2222//srv/restic", "sftp://backup.example:2222//srv/restic"],
  ["rest:https://nutzer:ab/cd@[::1]:8000/app", "rest:https://[::1]:8000/app"],
  ["rest:https://nutzer:12/ab@h", "rest:https://h"],
  ["sftp:nutzer@backup.example:/srv/restic", "sftp:backup.example:/srv/restic"],
  ["rclone::sftp,host=backup.example,user=nutzer,pass=GEHEIM:app", "rclone::sftp:app"],
  ["rclone:fern,pass='a:GEHEIM':app", "rclone:fern:app"],
  ["rclone::webdav,url='https://nutzer:ab/cd@dav.example/app':pfad", "rclone::webdav:pfad"],
  // Go url.Parse liest die Adresse nicht und nennt sie samt dem Teil des Passworts vor / ? # als Port: beides fällt weg
  [
    'Fatal: parsing repository location failed: parse "https://nutzer:ab/cd@backup.example/app": invalid port ":ab" after host',
    'Fatal: parsing repository location failed: parse "https://": invalid port after host',
  ],
  ['Fatal: parse "https://nutzer:ab?cd@backup.example/app": invalid port ":ab" after host', 'Fatal: parse "https://": invalid port after host'],
  // Bei # schneidet Go die Adresse vorher ab; ein @ im Rest des Passworts sähe wie das Ende der Zugangsdaten aus
  ['Fatal: parse "https://nutzer:ab": invalid port ":ab" after host', 'Fatal: parse "https://": invalid port after host'],
  ['Fatal: parse "https://nutzer:ab/@cd": invalid port ":ab" after host', 'Fatal: parse "https://": invalid port after host'],
  ['Fatal: parse "https://nutzer:geheim@backup.example:8OOO/app": invalid port ":8OOO" after host', 'Fatal: parse "https://": invalid port after host'],
  ['Fatal: parse \\"https://nutzer:ab/cd@backup.example\\": invalid port', 'Fatal: parse \\"https://\\": invalid port'],
  // Leerraum, " oder Umlaut im Passwort: Go nennt die Adresse in Go-Schreibweise (\" für ")
  [
    'Fatal: parsing repository location failed: parse "https://nutzer:ab cd@backup.example/app": net/url: invalid userinfo',
    'Fatal: parsing repository location failed: parse "https://": net/url: invalid userinfo',
  ],
  ['Fatal: parse "https://nutzer:ab\\"c d@backup.example/app": net/url: invalid userinfo', 'Fatal: parse "https://": net/url: invalid userinfo'],
  ['Fatal: parse "https://nutzer:äb@backup.example/app": net/url: invalid userinfo', 'Fatal: parse "https://": net/url: invalid userinfo'],
  ['Fatal: parse "https://nutzer:ab%zz@backup.example/app": invalid URL escape "%zz"', 'Fatal: parse "https://": invalid URL escape'],
  // Meldungen mit mehreren Adressen, Leerraum oder " beenden eine Adresse
  ["rest:https://nutzer:ab/cd@backup.example: connection refused", "rest:https://backup.example: connection refused"],
  // Passwort mit Ziffern vor dem /: Go liest sie als Port, restic kommt bis zum Verbinden und nennt die Adresse mit „: “
  [
    'Fatal: unable to open repository at rest:https://nutzer:12/cd@backup.example:8000: Get "https://nutzer:12/cd@backup.example:8000/config": dial tcp',
    'Fatal: unable to open repository at rest:https://backup.example:8000: Get "https://backup.example:8000/config": dial tcp',
  ],
  ["Fatal: repository does not exist at rest:https://nutzer:12/cd@[::1]:8000: x", "Fatal: repository does not exist at rest:https://[::1]:8000: x"],
  ["a rest:https://u:ab/cd@h1/x und b s3:https://v:ef/gh@h2/y", "a rest:https://h1/x und b s3:https://h2/y"],
  ["(https://h/x)(https://u:p@g/y)", "(https://h/x)(https://g/y)"],
  [
    'Fatal: unable to open config file: Get "https://nutzer:***@backup.example/app/config": EOF',
    'Fatal: unable to open config file: Get "https://backup.example/app/config": EOF',
  ],
  [
    "Fatal: unable to open repository at sftp:nutzer@backup.example:/srv/restic: ssh: handshake failed",
    "Fatal: unable to open repository at sftp:backup.example:/srv/restic: ssh: handshake failed",
  ],
  ["Fatal: create repository at rclone::sftp,host=h,pass=GEHEIM:app failed", "Fatal: create repository at rclone::sftp:app failed"],
  // restic --json: exit_error mit \n vor dem Repository („unable to open config file: %v\n%v“), so in backup.err und last_error
  ["Fatal: unable to open config file: EOF\\nrclone::sftp,host=h,pass=GEHEIM:app", "Fatal: unable to open config file: EOF\\nrclone::sftp:app"],
  [
    "Fatal: unable to open config file: EOF\\nsftp:nutzer@backup.example:/srv/restic",
    "Fatal: unable to open config file: EOF\\nsftp:backup.example:/srv/restic",
  ],
  // Die übrigen Fälle aus dem Test von Haben
  ["rest:https://nutzer:ab/cd@ef@backup.example:8000/haben", "rest:https://backup.example:8000/haben"],
  ["rest:https://nutzer:ab%2Fcd@backup.example/haben", "rest:https://backup.example/haben"],
  ["rest:https://nutzer:a'b/cd@backup.example/haben", "rest:https://backup.example/haben"],
  ["s3:https://SCHLUESSEL:ab/cd@s3.example.com/haben-backup", "s3:https://s3.example.com/haben-backup"],
  ["s3:https://SCHLUESSEL:GE@HEIM@s3.example.com/haben-backup", "s3:https://s3.example.com/haben-backup"],
  ['Fatal: parse "https://nutzer:ab/cd@ef@backup.example/haben": invalid port ":ab" after host', 'Fatal: parse "https://": invalid port after host'],
  ["rest:https://nutzer:geheim@backup.example:8OOO/haben", "rest:https://backup.example:8OOO/haben"],
  ["rest:https://h:8000/a@b", "rest:https://b"],
  // Ohne Zugangsdaten bleibt alles stehen, auch ein @ im Pfad
  ...[
    "rest:https://h/app@2026",
    "sftp://h//srv/a@b",
    "rest:https://[::1]:8000/a@b",
    "rest:https://h?x@y",
    "https://h/x,mail:a@b.de",
    "(https://h/x)(https://g/y@z)",
    "s3:s3.example.com/app-backup",
    "rest:https://h/haben?x@y",
    "rclone:fern:haben",
    "/repo",
    "b2:bucket:pfad",
    "Kette und Siegel geprüft, Mail an max@example.com",
    'pg_dump: error: connection to server at "db" (10.0.0.2), port 5432 failed',
  ].map((text): [string, string] => [text, text]),
];

/**
 * Verbindungszeichenketten von rclone mit Anführungszeichen (rclone-Doku „Connection strings“). Die Fälle stammen aus
 * Speicherstadt/haben, apps/web/src/server/modules/betrieb/restic-ziel.test.ts: Dort gilt dieselbe Regel.
 */
const RCLONE_ZIELE: [string, string][] = [
  ["rclone::sftp,host=backup.example,user=nutzer,pass=GEHEIM:haben", "rclone::sftp:haben"],
  ["rclone:fern,pass='a:GEHEIM':haben", "rclone:fern:haben"],
  // Namen dürfen bei rclone auch Leerzeichen, +, @ und Umlaute haben
  ...["mein speicher", "büro", "a+b", "max@fern"].map((name): [string, string] => [`rclone:${name},pass=GEHEIM:haben`, `rclone:${name}:haben`]),
  ["rclone:fern,pass=GE HEIM:haben", "rclone:fern:haben"],
  // Ein Anführungszeichen mitten im Wert beginnt keinen neuen, ein verdoppeltes beendet ihn nicht
  ["rclone:fern,user=O'Brien,pass='a:GEHEIM':haben", "rclone:fern:haben"],
  ['rclone:fern,user=5",pass="a:GEHEIM":haben', "rclone:fern:haben"],
  ["rclone:fern,pass='a'':GEHEIM':haben", "rclone:fern:haben"],
  ['rclone:fern,pass="a"":GEHEIM",key_pem:haben', "rclone:fern:haben"],
  // Kommas und Doppelpunkte in einem Wert in Anführungszeichen gehören zum Wert
  ['rclone:fern,pass="a,b:GEHEIM":haben', "rclone:fern:haben"],
  ["rclone:fern,pass='a,GEHEIM':haben", "rclone:fern:haben"],
  ["rclone::webdav,url='https://dav.example',user=max@firma.example,pass='a:GEHEIM':haben", "rclone::webdav:haben"],
  ["rclone::webdav,url='https://nutzer:ab/cd@dav.example/haben':pfad", "rclone::webdav:pfad"],
  ['rclone::webdav,url="https://nutzer:ab/cd@dav.example/haben",pass="a b:GEHEIM":pfad', "rclone::webdav:pfad"],
  // Ohne schließendes Anführungszeichen ist nicht zu sehen, wo das Passwort endet
  ["rclone:fern,pass='a:GEHEIM:haben", "rclone:fern"],
  ['rclone:fern,pass="a,GEHEIM:haben', "rclone:fern"],
  // Anführungszeichen an der falschen Stelle: um den ganzen Parameter oder nach einem Leerzeichen
  ...[`"pass=a:GEHEIM"`, `'pass=a:GEHEIM'`, `pass = "a:GEHEIM"`, `pass= "a:GEHEIM"`].map((falsch): [string, string] => [
    `rclone:fern,${falsch}:haben`,
    "rclone:fern:haben",
  ]),
];

describe("rclone-Werte in Anführungszeichen", () => {
  it.each(RCLONE_ZIELE)("Angriff: das Ziel %s", (ziel, erwartet) => {
    expect(targetWithoutCredentials(ziel)).toBe(erwartet);
  });

  it.each(RCLONE_ZIELE)("Angriff: eine Meldung mit %s", (ziel, erwartet) => {
    expect(messageWithoutCredentials(`Fatal: ${ziel}`)).toBe(`Fatal: ${erwartet}`);
  });

  // restic --json schreibt " in der Meldung als \"
  it.each(RCLONE_ZIELE)("Angriff: eine JSON-Meldung mit %s", (ziel, erwartet) => {
    expect(messageWithoutCredentials(JSON.stringify({ message: ziel }))).toContain(`{"message":"${erwartet}`);
    expect(messageWithoutCredentials(JSON.stringify({ message: ziel }))).not.toContain("GEHEIM");
  });

  // Solche Namen lehnt rclone ab; das Ziel steht trotzdem im Log, also fallen die Parameter auch hier weg
  it.each(["fern!", "fern(alt)", "a&b", "nas#2"])("Angriff: Parameter hinter dem Namen %s", (name) => {
    expect(targetWithoutCredentials(`rclone:${name},pass=GEHEIM:haben`)).toBe(`rclone:${name}:haben`);
    expect(messageWithoutCredentials(`Fatal: rclone:${name},pass=GEHEIM:haben`)).toBe(`Fatal: rclone:${name}:haben`);
  });

  it("Angriff: ein Wert in Anführungszeichen über mehrere Zeilen des Ziels", () => {
    expect(targetWithoutCredentials('rclone:fern,pass="a\nGEHEIM":haben')).toBe("rclone:fern:haben");
  });
});

describe("Meldungen ohne Zugangsdaten (restic-ziel.sh)", () => {
  it.each(MELDUNGEN)("%s", (text, erwartet) => {
    expect(messageWithoutCredentials(text)).toBe(erwartet);
  });

  it("gibt in keinem anderen Skript RESTIC_REPOSITORY ungefiltert aus", () => {
    const roh = readdirSync(DIR)
      .filter((datei) => datei.endsWith(".sh") && datei !== "restic-ziel.sh")
      .flatMap((datei) =>
        readFileSync(join(DIR, datei), "utf8")
          .split("\n")
          .filter((zeile) => /\$\{?RESTIC_REPOSITORY/.test(zeile) && !zeile.trimStart().startsWith("#"))
          .map((zeile) => `${datei}: ${zeile.trim()}`),
      );
    expect(roh).toEqual([]);
  });

  it("legt das Repository in keinem anderen Skript ohne init_repository an", () => {
    const roh = readdirSync(DIR)
      .filter((datei) => datei.endsWith(".sh") && datei !== "restic-ziel.sh")
      .flatMap((datei) =>
        readFileSync(join(DIR, datei), "utf8")
          .split("\n")
          .filter((zeile) => /\brestic init\b/.test(zeile) && !zeile.trimStart().startsWith("#"))
          .map((zeile) => `${datei}: ${zeile.trim()}`),
      );
    expect(roh).toEqual([]);
  });
});

describe("Anlegen des Repositorys (init_repository, von backup.sh beim ersten Lauf)", () => {
  // Wie restic 0.19.1 init (cmd/restic/cmd_init.go): Es nennt das Repository über location.StripPassword, das für
  // sftp:, s3: und rclone: die Adresse unverändert lässt (location.NoPassword) und für rest: den Nutzer zeigt
  const stubs = mkdtempSync(join(tmpdir(), "backup-"));
  writeFileSync(
    join(stubs, "restic"),
    [
      "#!/bin/sh",
      '[ "$1" = init ] || exit 2',
      'if [ -n "$INIT_FEHLER" ]; then echo "Fatal: create repository at $RESTIC_REPOSITORY failed: connection refused" >&2; exit 1; fi',
      'printf "created restic repository 1234567890 at %s\\n\\nPlease note that knowledge of your password is required to access\\n" "$RESTIC_REPOSITORY"',
    ].join("\n"),
  );
  chmodSync(join(stubs, "restic"), 0o755);
  afterAll(() => rmSync(stubs, { recursive: true, force: true }));

  const initRepository = (repository: string, fehler = false) =>
    spawnSync("bash", ["-c", `source "${join(DIR, "restic-ziel.sh")}" && init_repository`], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${stubs}:${process.env.PATH}`, RESTIC_REPOSITORY: repository, INIT_FEHLER: fehler ? "1" : "" },
    });

  const ZIELE = [
    ["rest:https://nutzer:ab/cd@backup.example/app", "rest:https://backup.example/app"],
    ["sftp:nutzer@backup.example:/srv/restic", "sftp:backup.example:/srv/restic"],
    ["rclone::sftp,host=backup.example,user=nutzer,pass=GEHEIM:app", "rclone::sftp:app"],
  ];

  it.each(ZIELE)("nennt %s ohne Zugangsdaten, auch in der Ausgabe von restic", (repository, ziel) => {
    const r = initRepository(repository);
    expect(r.stdout).toBe(
      `Lege das restic-Repository ${ziel} an …\ncreated restic repository 1234567890 at ${ziel}\n\nPlease note that knowledge of your password is required to access\n`,
    );
    expect(r.status, r.stderr).toBe(0);
  });

  it.each(ZIELE)("meldet einen Fehlschlag mit %s ohne Zugangsdaten", (repository, ziel) => {
    const r = initRepository(repository, true);
    expect(r.stderr).toBe(`Fatal: create repository at ${ziel} failed: connection refused\n`);
    expect(r.status).toBe(1);
  });
});

describe("Fehlerausgabe eines Laufs (stream_without_credentials)", () => {
  it("filtert jede Zeile, auch eine letzte ohne Zeilenumbruch", () => {
    const r = spawnSync("bash", ["-c", `source "${join(DIR, "restic-ziel.sh")}" && stream_without_credentials`], {
      input: "Fatal: at sftp:nutzer@h:/srv: x\nrest:https://n:ab/cd@h/p",
      encoding: "utf8",
    });
    expect(r.stdout).toBe("Fatal: at sftp:h:/srv: x\nrest:https://h/p\n");
  });

  it("geht in backup.sh und restore-check.sh in Log und Fehlerdatei", () => {
    for (const datei of ["backup.sh", "restore-check.sh"]) expect(readFileSync(join(DIR, datei), "utf8"), datei).toMatch(/^ausgabe_filtern "/m);
  });

  it("nennt das Repository nicht, wenn restic im Test-Restore scheitert", () => {
    // restic 0.19.1 nennt das Repository in „unable to open repository at %v: %v“ über location.StripPassword, das für
    // sftp:, s3: und rclone: nichts entfernt
    const stubs = mkdtempSync(join(tmpdir(), "backup-"));
    try {
      writeFileSync(join(stubs, "restic"), '#!/bin/sh\necho "Fatal: unable to open repository at $RESTIC_REPOSITORY: dial tcp" >&2\nexit 1\n');
      // rclone gehört ins Image; ohne den Stub bräche die Vorprüfung ab, bevor restic überhaupt läuft
      writeFileSync(join(stubs, "rclone"), "#!/bin/sh\nexit 0\n");
      for (const name of ["restic", "rclone"]) chmodSync(join(stubs, name), 0o755);
      const r = spawnSync("bash", [join(DIR, "restore-check.sh")], {
        encoding: "utf8",
        timeout: 10_000,
        env: {
          ...process.env,
          PATH: `${stubs}:${process.env.PATH}`,
          BACKUP_HOST: "app",
          BACKUP_TAG: "app",
          RESTIC_PASSWORD: "test",
          BACKUP_STATE: stubs,
          RESTIC_REPOSITORY: "rclone::sftp,host=backup.example,user=nutzer,pass=GEHEIM:app",
        },
      });
      expect(r.stderr).toContain("Fatal: unable to open repository at rclone::sftp:app: dial tcp");
      expect(r.stderr).not.toContain("GEHEIM");
      expect(readFileSync(join(stubs, "status.json"), "utf8")).not.toContain("GEHEIM");
      expect(r.status).toBe(1);
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
  });
});

describe("Log beim Start des Zeitplans (entrypoint.sh)", () => {
  // Statt zu warten und zu sichern endet der Zeitplan nach der ersten Runde: sleep kehrt sofort zurück, backup.sh
  // beendet den Zeitplan mit SIGTERM wie docker stop
  const stubs = mkdtempSync(join(tmpdir(), "backup-"));
  writeFileSync(join(stubs, "sleep"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(stubs, "backup.sh"), '#!/bin/sh\nkill -TERM "$PPID"\n');
  // rclone ist im Image; die Vorprüfung bricht ohne die Binärdatei ab, bevor die Zeile mit dem Ziel erscheint
  writeFileSync(join(stubs, "rclone"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(stubs, "sleep"), 0o755);
  chmodSync(join(stubs, "backup.sh"), 0o755);
  chmodSync(join(stubs, "rclone"), 0o755);
  afterAll(() => rmSync(stubs, { recursive: true, force: true }));

  it.each([
    ["rest:https://nutzer:ab/cd@backup.example/app", "rest:https://backup.example/app"],
    ["sftp:nutzer@backup.example:/srv/restic", "sftp:backup.example:/srv/restic"],
    ["rclone::sftp,host=backup.example,user=nutzer,pass=GEHEIM:app", "rclone::sftp:app"],
  ])("nennt %s ohne Zugangsdaten", (repository, ziel) => {
    const r = spawnSync("bash", [join(DIR, "entrypoint.sh")], {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        PATH: `${stubs}:${process.env.PATH}`,
        BACKUP_TIME: "03:15",
        TZ: "Europe/Berlin",
        RESTIC_REPOSITORY: repository,
        BACKUP_STATE: stubs,
      },
    });
    expect(r.stdout.split("\n")[0]).toBe(`Backup täglich um 03:15 (Europe/Berlin) nach ${ziel}`);
    expect(r.status, r.stderr).toBe(0);
  });
});

describe("Geheime Teile des eingestellten Ziels (geheime_teile_entfernen)", () => {
  // rclone 1.76.0 nennt eine Verbindungszeichenkette in eigener Form, ohne rclone: davor; die Regeln oben erkennen sie
  // daran nicht. So in test/image.sh mit echtem rclone gesehen.
  it.each([
    [
      "rclone::sftp,host=backup.example,user=nutzer,pass=GEHEIM:app",
      'rclone: CRITICAL: Failed to create file system for ":sftp,host=backup.example,user=nutzer,pass=GEHEIM:app": input too short',
      'rclone: CRITICAL: Failed to create file system for ":sftp:app": input too short',
    ],
    // Ein Wert in "…" (rclone-Doku „Connection strings“): rclone nennt ihn in Go-Schreibweise mit \" statt ", so mit
    // rclone 1.76.0 gesehen; das wörtliche Stück aus dem Ziel steht so nicht in der Meldung
    [
      'rclone::sftp,host=backup.example,user=nutzer,pass="GEHEIM-1234":app',
      'rclone: CRITICAL: Failed to create file system for ":sftp,host=backup.example,user=nutzer,pass=\\"GEHEIM-1234\\":app": input too short',
      'rclone: CRITICAL: Failed to create file system for ":sftp:app": input too short',
    ],
    ["rest:https://nutzer:GEHEIM@backup.example/app", "Anmeldung als nutzer:GEHEIM@backup.example abgelehnt", "Anmeldung als backup.example abgelehnt"],
    ["rest:https://hans:GEHEIM@host/app", "x https://hans:GEHEIM@host/app y", "x https://host/app y"],
  ])("Angriff: %s erscheint in keiner Form", (repository, text, erwartet) => {
    expect(messageWithoutCredentials(text, repository)).toBe(erwartet);
  });

  it("lässt kurze Stücke stehen, damit kein gewöhnliches Wort aus Meldungen fällt", () => {
    expect(messageWithoutCredentials("Mail an u@hof.example", "rest:https://u@h/x")).toBe("Mail an u@hof.example");
  });
});
