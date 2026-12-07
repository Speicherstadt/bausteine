import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseBackupStatusText } from "../../../packages/operations/src/backup-status.ts";

/**
 * Abläufe des Images mit einem Ersatz für restic (test/restic-ersatz): schnell und ohne Docker. Dasselbe mit echtem
 * restic und rclone und den Beispielen prüft test/image.sh.
 */
const BIN = fileURLToPath(new URL("../bin/", import.meta.url));
const ERSATZ = fileURLToPath(new URL("./restic-ersatz/", import.meta.url));

let arbeit = "";
afterEach(() => {
  if (arbeit) rmSync(arbeit, { recursive: true, force: true });
});

/** Neues Arbeitsverzeichnis mit Zustand, Repository, Daten und einem Protokoll der Skripte der App */
function umgebung() {
  arbeit = mkdtempSync(join(tmpdir(), "backup-ablauf-"));
  const pfade = { state: join(arbeit, "zustand"), repo: join(arbeit, "repo"), daten: join(arbeit, "daten"), protokoll: join(arbeit, "protokoll") };
  for (const pfad of [pfade.daten, pfade.protokoll]) mkdirSync(pfad);
  writeFileSync(join(pfade.daten, "beleg.txt"), "Beleg");
  return pfade;
}

/** Ausführbares Skript der App unter <arbeit>/<name> */
function skript(name: string, inhalt: string) {
  const pfad = join(arbeit, name);
  mkdirSync(join(pfad, ".."), { recursive: true });
  writeFileSync(pfad, `#!/bin/bash\nset -euo pipefail\n${inhalt}\n`);
  chmodSync(pfad, 0o755);
  return pfad;
}

type Pfade = ReturnType<typeof umgebung>;

function lauf(befehl: string[], p: Pfade, env: Record<string, string> = {}, input = "") {
  const r = spawnSync("bash", [join(BIN, befehl[0]!), ...befehl.slice(1)], {
    encoding: "utf8",
    input,
    timeout: 20_000,
    env: {
      PATH: `${ERSATZ}:${BIN}:${process.env.PATH}`,
      BACKUP_STATE: p.state,
      RESTIC_REPOSITORY: p.repo,
      RESTIC_PASSWORD: "test",
      BACKUP_HOST: "app",
      BACKUP_TAG: "app",
      PROTOKOLL: p.protokoll,
      ...env,
    },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Die Statusdatei, wie sie ist; jede muss das Schema von `operations` bestehen, das Format 1 für TypeScript liest */
const status = (p: Pfade) => {
  const inhalt = readFileSync(join(p.state, "status.json"), "utf8");
  expect(parseBackupStatusText(inhalt)).toMatchObject({ ok: true });
  return JSON.parse(inhalt);
};
const aufrufe = (p: Pfade) => (existsSync(join(p.repo, "aufrufe")) ? readFileSync(join(p.repo, "aufrufe"), "utf8").split("\n") : []);

/** Skripte der App, die ihre Argumente protokollieren; pruefen meldet eine Zusammenfassung */
function appSkripte(pruefen = 'echo "Stand ok: $(cat "$1/stand.txt")"') {
  return {
    BACKUP_ABLEGEN: skript("app/ablegen", 'printf "%s\\n" "$#" "$1" > "$PROTOKOLL/ablegen"\necho "Stand der App" > "$1/stand.txt"'),
    BACKUP_PRUEFEN: skript("app/pruefen", `printf "%s\\n" "$#" "$1" "$BACKUP_SNAPSHOT" > "$PROTOKOLL/pruefen"\n${pruefen}`),
    BACKUP_EINSPIELEN: skript("app/einspielen", 'printf "%s\\n" "$#" "$(cat "$1/stand.txt")" > "$PROTOKOLL/einspielen"'),
  };
}

describe("Ausgeschaltet", () => {
  it("sichert ohne Ziel nichts, endet ohne Fehler und schreibt „ausgeschaltet“ in den Status", () => {
    const p = umgebung();
    for (const befehl of ["backup.sh", "restore-check.sh"]) {
      const r = lauf([befehl], p, { RESTIC_REPOSITORY: "", ...appSkripte() });
      expect(r.code, r.stderr).toBe(0);
      expect(r.stdout).toContain("ausgeschaltet");
      expect(status(p)).toMatchObject({ format: 1, enabled: false, target: null });
    }
    expect(existsSync(join(p.protokoll, "ablegen"))).toBe(false);
    expect(existsSync(p.repo)).toBe(false);
  });

  it("behält frühere Läufe im Status, wenn es ausgeschaltet wird", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, appSkripte());
    lauf(["backup.sh"], p, { RESTIC_REPOSITORY: "" });
    expect(status(p)).toMatchObject({ enabled: false, lastRun: { ok: true } });
  });

  it("scheitert mit Grund im Status, wenn zum Ziel das Passwort fehlt", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { RESTIC_PASSWORD: "", ...appSkripte() });
    expect(r.code).toBe(1);
    expect(status(p)).toMatchObject({ enabled: true, lastRun: { ok: false } });
    expect(status(p).lastRun.message).toContain("RESTIC_PASSWORD");
  });
});

describe("Statusdatei", () => {
  it("zählt eine abgeschnittene Statusdatei als leer und schreibt danach wieder gültiges JSON", () => {
    const p = umgebung();
    mkdirSync(p.state, { recursive: true });
    // Ein Rest des alten Status, mitten im zweiten Objekt abgeschnitten (etwa nach einem Absturz beim Schreiben)
    writeFileSync(join(p.state, "status.json"), '{"format":1,"lastRun":null}\n{"form');
    expect(lauf(["backup.sh"], p, { RESTIC_REPOSITORY: "" }).code).toBe(0);
    expect(status(p)).toMatchObject({ format: 1, enabled: false, target: null });
  });
});

describe("Zeitplan", () => {
  it("trägt beim Start mit Ziel sofort „eingeschaltet“ und das Ziel ein, nicht erst nach dem ersten Backup", async () => {
    const p = umgebung();
    lauf(["backup.sh"], p, { RESTIC_REPOSITORY: "" });
    expect(status(p).enabled).toBe(false);
    const kind = spawn("bash", [join(BIN, "entrypoint.sh")], {
      detached: true,
      stdio: "ignore",
      env: {
        PATH: `${ERSATZ}:${BIN}:${process.env.PATH}`,
        BACKUP_STATE: p.state,
        RESTIC_REPOSITORY: p.repo,
        RESTIC_PASSWORD: "t",
        BACKUP_HOST: "app",
        BACKUP_TAG: "app",
        BACKUP_TIME: "03:15",
      },
    });
    try {
      for (let i = 0; i < 30 && status(p).enabled !== true; i++) await new Promise((weiter) => setTimeout(weiter, 100));
    } finally {
      process.kill(-kind.pid!, "SIGKILL");
    }
    expect(status(p)).toMatchObject({ enabled: true, target: p.repo });
  });
});

describe("Backup", () => {
  it("legt den Stand ab, sichert ihn mit BACKUP_PATHS und trägt Ergebnis, Dauer und Größe ein", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { BACKUP_PATHS: p.daten, ...appSkripte() });
    expect(r.code, r.stderr).toBe(0);
    expect(readFileSync(join(p.protokoll, "ablegen"), "utf8")).toBe(`1\n${p.state}/stand\n`);
    const s = status(p);
    expect(s).toMatchObject({ format: 1, enabled: true, target: p.repo, lastRun: { ok: true, snapshot: "00000001", message: "2 Dateien" } });
    expect(s.lastRun.sizeBytes).toBeGreaterThan(0);
    expect(s.lastRun.durationSeconds).toBeGreaterThanOrEqual(0);
    expect(s.lastSuccess).toBe(s.lastRun.end);
    expect(readFileSync(join(p.repo, "snapshots/00000001", p.daten, "beleg.txt"), "utf8")).toBe("Beleg");
    expect(existsSync(join(p.state, "stand")), "der abgelegte Stand bleibt nicht liegen").toBe(false);
  });

  it("bewahrt nach den Standardfristen auf, oder nach den eingestellten", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, appSkripte());
    lauf(["backup.sh"], p, { BACKUP_KEEP_WEEKLY: "0", BACKUP_KEEP_MONTHLY: "24", BACKUP_KEEP_YEARLY: "11", ...appSkripte() });
    const forget = aufrufe(p).filter((z) => z.startsWith("forget"));
    expect(forget[0]).toContain("--keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune");
    expect(forget[1]).toContain("--keep-daily 14 --keep-monthly 24 --keep-yearly 11 --prune");
  });

  it("lehnt eine Aufbewahrung ohne jede Frist ab", () => {
    const p = umgebung();
    const keine = { BACKUP_KEEP_DAILY: "0", BACKUP_KEEP_WEEKLY: "0", BACKUP_KEEP_MONTHLY: "0", BACKUP_KEEP_YEARLY: "0" };
    expect(lauf(["backup.sh"], p, { ...keine, ...appSkripte() }).code).toBe(1);
    expect(status(p).lastRun.message).toContain("Aufbewahrung");
  });

  it("scheitert, wenn „Stand ablegen“ scheitert oder nichts ablegt, und sichert dann nichts", () => {
    const p = umgebung();
    for (const inhalt of ['echo "Datenbank nicht erreichbar" >&2; exit 3', "true"]) {
      const r = lauf(["backup.sh"], p, { ...appSkripte(), BACKUP_ABLEGEN: skript("app/ablegen-kaputt", inhalt) });
      expect(r.code).toBe(1);
      expect(status(p).lastRun.ok).toBe(false);
    }
    expect(aufrufe(p).some((z) => z.startsWith("backup"))).toBe(false);
    expect(status(p).lastRun.message).toContain("nichts abgelegt");
  });

  it("scheitert bei einem ungültigen BACKUP_LOCK_WAIT mit Grund im Status", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { BACKUP_LOCK_WAIT: "eine Stunde", ...appSkripte() });
    expect(r.code).toBe(1);
    expect(r.stderr).not.toContain("Ein anderes Backup läuft noch");
    expect(status(p)).toMatchObject({ enabled: true, lastRun: { ok: false } });
    expect(status(p).lastRun.message).toContain("BACKUP_LOCK_WAIT");
  });

  it("lässt keine zwei Läufe gleichzeitig zu", async () => {
    const p = umgebung();
    const env = { ...appSkripte(), BACKUP_ABLEGEN: skript("app/langsam", 'sleep 2\necho x > "$1/stand.txt"'), BACKUP_LOCK_WAIT: "0" };
    const erster = new Promise<number | null>((fertig) => {
      const kind = spawn("bash", [join(BIN, "backup.sh")], {
        env: {
          PATH: `${ERSATZ}:${BIN}:${process.env.PATH}`,
          BACKUP_STATE: p.state,
          RESTIC_REPOSITORY: p.repo,
          RESTIC_PASSWORD: "t",
          BACKUP_HOST: "app",
          BACKUP_TAG: "app",
          ...env,
        },
      });
      kind.on("exit", fertig);
    });
    await new Promise((weiter) => setTimeout(weiter, 700));
    const zweiter = lauf(["backup.sh"], p, env);
    expect(zweiter.code).toBe(1);
    expect(zweiter.stderr).toContain("Ein anderes Backup läuft noch");
    expect(await erster).toBe(0);
  });
});

describe("Test-Restore", () => {
  it("folgt auf das erste Backup, gibt dem Skript der App den Stand und den Snapshot und trägt die Zusammenfassung ein", () => {
    const p = umgebung();
    expect(lauf(["backup.sh"], p, appSkripte()).code).toBe(0);
    const [anzahl, stand, snapshot] = readFileSync(join(p.protokoll, "pruefen"), "utf8").split("\n");
    expect(anzahl).toBe("1");
    expect(stand).toMatch(new RegExp(`/wurzel${p.state}/stand$`));
    expect(snapshot).toBe("00000001");
    expect(status(p).lastRestoreCheck).toMatchObject({ ok: true, snapshot: "00000001", message: "Stand ok: Stand der App, 5% der Daten gelesen" });
  });

  it("läuft erst nach RESTORE_CHECK_DAYS wieder, mit 0 nie", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, appSkripte());
    lauf(["backup.sh"], p, appSkripte());
    expect(aufrufe(p).filter((z) => z.startsWith("check"))).toHaveLength(1);
    const q = umgebung();
    lauf(["backup.sh"], q, { RESTORE_CHECK_DAYS: "0", ...appSkripte() });
    expect(aufrufe(q).filter((z) => z.startsWith("check"))).toHaveLength(0);
  });

  it("scheitert, wenn „Stand prüfen“ einen Fehler meldet, und steht so im Status; das Backup bleibt erfolgreich", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, appSkripte('echo "Hash-Kette im Stand gebrochen" >&2; exit 1'));
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("Test-Restore fehlgeschlagen; das Backup selbst ist erfolgreich.");
    expect(status(p).lastRun.ok).toBe(true);
    expect(status(p).lastRestoreCheck).toMatchObject({ ok: false, snapshot: "00000001" });
    expect(status(p).lastRestoreCheck.message).toContain("Hash-Kette im Stand gebrochen");
    expect(lauf(["restore-check.sh"], p, appSkripte('echo "kaputt" >&2; exit 1')).code).toBe(1);
  });

  it("scheitert, wenn restic check Fehler im Repository findet", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, { RESTORE_CHECK_DAYS: "0", ...appSkripte() });
    expect(lauf(["restore-check.sh"], p, { RESTIC_ERSATZ_CHECK_FEHLER: "1", ...appSkripte() }).code).toBe(1);
    expect(status(p).lastRestoreCheck.message).toContain("repository contains errors");
    expect(existsSync(join(p.protokoll, "pruefen"))).toBe(false);
  });

  it("holt einzelne Dateien aus dem Snapshot mit backup-datei", () => {
    const p = umgebung();
    const pruefen = skript("app/pruefen-datei", `echo "Beleg: $(backup-datei "${p.daten}/beleg.txt")"`);
    lauf(["backup.sh"], p, { BACKUP_PATHS: p.daten, ...appSkripte(), BACKUP_PRUEFEN: pruefen });
    expect(status(p).lastRestoreCheck.message).toBe("Beleg: Beleg, 5% der Daten gelesen");
  });
});

describe("Wiederherstellen", () => {
  it("spielt erst nach „ja“ ein und gibt dem Skript der App Stand und Wurzel mit den Pfaden aus BACKUP_PATHS", () => {
    const p = umgebung();
    const env = { BACKUP_PATHS: p.daten, ...appSkripte() };
    env.BACKUP_EINSPIELEN = skript("app/einspielen", `printf "%s\\n" "$#" "$(cat "$1/stand.txt")" "$(cat "$2${p.daten}/beleg.txt")" > "$PROTOKOLL/einspielen"`);
    lauf(["backup.sh"], p, env);
    expect(lauf(["restore.sh", "latest"], p, env, "nein\n").code).toBe(1);
    expect(existsSync(join(p.protokoll, "einspielen"))).toBe(false);
    const r = lauf(["restore.sh", "latest"], p, env, "ja\n");
    expect(r.code, r.stderr).toBe(0);
    expect(readFileSync(join(p.protokoll, "einspielen"), "utf8")).toBe("2\nStand der App\nBeleg\n");
  });

  it("ruft das Skript der App auch für einen Snapshot ohne Stand, damit es ein altes Format unter der Wurzel findet", () => {
    const p = umgebung();
    // Ein Snapshot von vor dem Umstieg: nur die Datei der alten Fassung, kein Stand
    mkdirSync(join(p.repo, "snapshots/00000001/alt"), { recursive: true });
    writeFileSync(join(p.repo, "config"), "");
    writeFileSync(join(p.repo, "snapshots/00000001/alt/dump.sql"), "alter Dump");
    const einspielen = skript("app/einspielen-alt", 'cat "$2/alt/dump.sql" > "$PROTOKOLL/einspielen"');
    const r = lauf(["restore.sh", "00000001"], p, { BACKUP_EINSPIELEN: einspielen }, "ja\n");
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain("Im Snapshot fehlt der Stand");
    expect(readFileSync(join(p.protokoll, "einspielen"), "utf8")).toBe("alter Dump");
  });
});

describe("Angriffe", () => {
  it("Angriff: ein Ziel mit Zugangsdaten in der Adresse erscheint in keiner Ausgabe und keinem Status", () => {
    const p = umgebung();
    const env = { RESTIC_REPOSITORY: "rest:https://nutzer:GEHEIM@backup.example/app", RESTIC_ERSATZ_FEHLER: "1", ...appSkripte() };
    for (const befehl of ["backup.sh", "restore-check.sh", "restore.sh"]) {
      const r = lauf([befehl], p, env);
      expect(r.code, befehl).not.toBe(0);
      expect(r.stdout + r.stderr, befehl).not.toContain("GEHEIM");
      expect(r.stderr, befehl).toContain("rest:https://backup.example/app");
    }
    const datei = readFileSync(join(p.state, "status.json"), "utf8");
    expect(datei).not.toContain("GEHEIM");
    expect(status(p)).toMatchObject({ target: "rest:https://backup.example/app", lastRun: { ok: false }, lastRestoreCheck: { ok: false } });
    expect(readFileSync(join(p.state, "backup.err"), "utf8")).not.toContain("GEHEIM");
  });

  // rclone erlaubt in Namen von Abschnitten auch Leerzeichen, + und @ und Buchstaben außerhalb von ASCII (rclone-Doku
  // „Valid remote names“); Parameter dahinter überschreiben die Datei (rclone:<abschnitt>,pass=…:<pfad>). So mit echtem
  // restic 0.20.0 und rclone 1.76.0 gesehen: restic nennt das Ziel, rclone die Verbindungszeichenkette ohne rclone:.
  it.each(["mein ziel", "a+b", "büro", "nas@haus"])(
    "Angriff: der Abschnitt %s mit Passwort im Ziel erscheint in keiner Ausgabe und keinem Status",
    (abschnitt) => {
      const p = umgebung();
      const conf = join(arbeit, "rclone.conf");
      writeFileSync(conf, `[${abschnitt}]\ntype = sftp\n`);
      chmodSync(conf, 0o600);
      const rclone = skript("rclone", `printf '%s:\\n' "${abschnitt}"`);
      const env = {
        RESTIC_REPOSITORY: `rclone:${abschnitt},pass=GEHEIM-1234:app`,
        RCLONE_CONFIG: conf,
        RCLONE_BIN: rclone,
        RESTIC_ERSATZ_FEHLER: "1",
        ...appSkripte(),
      };
      for (const befehl of ["backup.sh", "restore-check.sh", "restore.sh"]) {
        const r = lauf([befehl], p, env);
        expect(r.code, befehl).not.toBe(0);
        expect(r.stdout + r.stderr, befehl).not.toContain("GEHEIM");
      }
      expect(readFileSync(join(p.state, "status.json"), "utf8")).not.toContain("GEHEIM");
      expect(status(p).target).toBe(`rclone:${abschnitt}:app`);
      expect(readFileSync(join(p.state, "backup.err"), "utf8")).not.toContain("GEHEIM");
    },
  );

  it("Angriff: wer die Statusdatei aus dem Volume liest, kann den abgelegten Stand der App während des Backups nicht lesen", () => {
    // App, Steuerzentrale und Monitoring lesen status.json aus dem Volume (README, „Statusdatei“), oft unter anderer
    // Nutzerkennung. Der Stand liegt im selben Volume und ist die ganze Datenbank; das Skript der App legt ihn mit den
    // gewöhnlichen Rechten seines Werkzeugs ab (sqlite3 VACUUM INTO, pg_dump: 644).
    const p = umgebung();
    const ablegen = skript("app/ablegen-rechte", 'echo "Datenbank" > "$1/app.db"\nchmod 644 "$1/app.db"\nstat -c %a "$1" > "$PROTOKOLL/rechte"');
    const r = lauf(["backup.sh"], p, { ...appSkripte(), BACKUP_ABLEGEN: ablegen, RESTORE_CHECK_DAYS: "0" });
    expect(r.code, r.stderr).toBe(0);
    const rechte = Number.parseInt(readFileSync(join(p.protokoll, "rechte"), "utf8"), 8);
    expect(rechte & 0o077, `Stand mit Rechten ${rechte.toString(8)}`).toBe(0);
  });

  it("Angriff: eine Snapshot-ID mit Shell-Befehl wird abgelehnt, bevor restic oder ein Skript der App sie sieht", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, { RESTORE_CHECK_DAYS: "0", ...appSkripte() });
    const marke = join(arbeit, "ausgefuehrt");
    for (const id of [`$(touch ${marke})`, `latest;touch ${marke}`, "`id`", "--password-command=id"]) {
      for (const befehl of ["restore-check.sh", "restore.sh"]) {
        const r = lauf([befehl, id], p, appSkripte(), "ja\n");
        expect(r.code, `${befehl} ${id}`).toBe(1);
        expect(r.stderr).toContain("Snapshot muss latest oder eine ID");
      }
    }
    expect(existsSync(marke)).toBe(false);
    expect(aufrufe(p).some((z) => z.includes("touch") || z.includes("password-command"))).toBe(false);
    expect(existsSync(join(p.protokoll, "pruefen"))).toBe(false);
  });

  it("Angriff: Pfade mit Leerzeichen und Shell-Zeichen gehen als ein Argument an das Skript der App, nie durch eine Shell", () => {
    const p = umgebung();
    const marke = join(arbeit, "ausgefuehrt");
    const ablegen = skript(
      `app/mit leer;touch ${marke.replaceAll("/", "_")}/ablegen`,
      'printf "%s\\n" "$#" "$1" > "$PROTOKOLL/ablegen"\necho x > "$1/stand.txt"',
    );
    const state = join(arbeit, "zu stand $(touch x)");
    const r = lauf(["backup.sh"], p, { ...appSkripte(), BACKUP_ABLEGEN: ablegen, BACKUP_STATE: state, RESTORE_CHECK_DAYS: "0" });
    expect(r.code, r.stderr).toBe(0);
    expect(readFileSync(join(p.protokoll, "ablegen"), "utf8")).toBe(`1\n${state}/stand\n`);
    expect(existsSync(marke)).toBe(false);
    expect(readdirSync(arbeit)).not.toContain("x");
  });

  it("Angriff: die Zusammenfassung von „Stand prüfen“ wird nur gespeichert, nie ausgeführt", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, appSkripte("echo '$(touch ausgefuehrt) `touch ausgefuehrt`'"));
    expect(status(p).lastRestoreCheck.message).toBe("$(touch ausgefuehrt) `touch ausgefuehrt`, 5% der Daten gelesen");
    expect(readdirSync(arbeit)).not.toContain("ausgefuehrt");
  });
});

describe("Kein Name einer App im Image (AGENTS.md, „Nie“)", () => {
  it("nennt in bin/ und im Containerfile keine App der Speicherstadt", () => {
    // Die Apps aus abnehmer.json. haben und soll sind auch gewöhnliche deutsche Wörter: Bei ihnen zählt nur, was nach
    // einem Namen aussieht (haben-backup, HABEN_KEY, /soll), nicht „die Form HH:MM haben“.
    const apps = (JSON.parse(readFileSync(new URL("../../../abnehmer.json", import.meta.url), "utf8")).repos as string[]).map((r) => r.split("/")[1]!);
    const woerter = ["haben", "soll"];
    const muster = apps.map((app) =>
      woerter.includes(app) ? new RegExp(`[-_/.]${app}\\b|\\b${app}[-_]|(?<![A-Za-z])${app.toUpperCase()}(?![A-Za-z])`) : new RegExp(`\\b${app}\\b`, "i"),
    );
    const dateien = [...readdirSync(BIN).map((d) => join(BIN, d)), fileURLToPath(new URL("../Containerfile", import.meta.url))];
    const treffer = dateien.flatMap((datei) =>
      readFileSync(datei, "utf8")
        .split("\n")
        .filter((zeile) => muster.some((m) => m.test(zeile)))
        .map((zeile) => `${datei}: ${zeile}`),
    );
    expect(apps.length).toBeGreaterThan(5);
    expect(treffer).toEqual([]);
  });
});

describe("Healthcheck (backup-gesund)", () => {
  const gesund = (p: Pfade, env: Record<string, string> = {}) => lauf(["backup-gesund"], p, env).code;
  const statusSetzen = (p: Pfade, inhalt: object) => {
    mkdirSync(p.state, { recursive: true });
    writeFileSync(join(p.state, "status.json"), JSON.stringify({ format: 1, ...inhalt }));
  };
  const vor = (stunden: number) => new Date(Date.now() - stunden * 3600_000).toISOString().replace(/\.\d+Z$/, "Z");

  it("ist gesund vor dem ersten Lauf und wenn das Backup ausgeschaltet ist", () => {
    const p = umgebung();
    expect(gesund(p)).toBe(0);
    statusSetzen(p, { enabled: false, lastRun: { ok: false }, lastSuccess: null });
    expect(gesund(p)).toBe(0);
    statusSetzen(p, { enabled: true, lastRun: null, lastSuccess: null });
    expect(gesund(p)).toBe(0);
  });

  it("ist gesund nach einem erfolgreichen Lauf und ungesund nach einem gescheiterten", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, appSkripte());
    expect(gesund(p)).toBe(0);
    lauf(["backup.sh"], p, { ...appSkripte(), BACKUP_ABLEGEN: skript("app/kaputt", "exit 1") });
    expect(gesund(p)).toBe(1);
  });

  it("ist ungesund, wenn das letzte erfolgreiche Backup älter als BACKUP_MAX_AGE_HOURS ist", () => {
    const p = umgebung();
    statusSetzen(p, { enabled: true, lastRun: { ok: true }, lastSuccess: vor(49) });
    expect(gesund(p)).toBe(1);
    expect(gesund(p, { BACKUP_MAX_AGE_HOURS: "72" })).toBe(0);
    statusSetzen(p, { enabled: true, lastRun: { ok: true }, lastSuccess: vor(47) });
    expect(gesund(p)).toBe(0);
  });
});

describe("Ungültiges RESTORE_CHECK_DAYS", () => {
  it("lässt das Backup laufen und nimmt 7 Tage, wie bisher in haben-backup", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { RESTORE_CHECK_DAYS: "jede Woche", ...appSkripte() });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain("der Test-Restore läuft alle 7 Tage");
    expect(status(p)).toMatchObject({ lastRun: { ok: true }, lastRestoreCheck: { ok: true } });
  });
});

describe("Ergebnis melden (BACKUP_MELDEN)", () => {
  /** Melde-Skript, das Argumente und den Stand der Statusdatei beim Aufruf protokolliert */
  const melden = (rest = "") =>
    skript("app/melden", `printf '%s %s %s\\n' "$#" "$2" "$(jq -c '{run: .lastRun.ok, check: .lastRestoreCheck.ok}' "$1")" >> "$PROTOKOLL/melden"\n${rest}`);

  it("bekommt nach Backup und Test-Restore die Statusdatei, die den Lauf schon enthält", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { ...appSkripte(), BACKUP_MELDEN: melden() });
    expect(r.code, r.stderr).toBe(0);
    expect(readFileSync(join(p.protokoll, "melden"), "utf8")).toBe('2 backup {"run":true,"check":null}\n2 restore_check {"run":true,"check":true}\n');
  });

  it("meldet auch einen gescheiterten Lauf", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, { ...appSkripte(), BACKUP_ABLEGEN: skript("app/kaputt", "exit 1"), BACKUP_MELDEN: melden() });
    expect(readFileSync(join(p.protokoll, "melden"), "utf8")).toBe('2 backup {"run":false,"check":null}\n');
  });

  it("lässt den Lauf nicht scheitern, wenn das Melden scheitert oder das Skript fehlt", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { ...appSkripte(), BACKUP_MELDEN: melden('echo "Datenbank weg" >&2; exit 2') });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain("Datenbank weg");
    expect(r.stderr).toContain("BACKUP_MELDEN ist fehlgeschlagen");
    expect(status(p).lastRun.ok).toBe(true);
    const q = umgebung();
    const s = lauf(["backup.sh"], q, { ...appSkripte(), BACKUP_MELDEN: join(arbeit, "gibt-es-nicht") });
    expect(s.code, s.stderr).toBe(0);
    expect(s.stderr).toContain("Ergebnis nicht gemeldet");
  });

  it("hält ein hängendes Melde-Skript nach BACKUP_MELDEN_TIMEOUT an, statt Lauf, Sperre und Zeitplan zu blockieren", () => {
    const p = umgebung();
    const beginn = Date.now();
    const r = lauf(["backup.sh"], p, { ...appSkripte(), BACKUP_MELDEN: melden("sleep 8"), BACKUP_MELDEN_TIMEOUT: "1" });
    expect(r.code, r.stderr).toBe(0);
    expect(Date.now() - beginn).toBeLessThan(6_000);
    expect(r.stderr).toContain("BACKUP_MELDEN ist fehlgeschlagen");
    expect(status(p)).toMatchObject({ lastRun: { ok: true }, lastRestoreCheck: { ok: true } });
  }, 30_000);

  it("Angriff: was das Melde-Skript über das Ziel ausgibt, erscheint ohne Zugangsdaten", () => {
    const p = umgebung();
    const env = {
      RESTIC_REPOSITORY: "rest:https://nutzer:GEHEIM@backup.example/app",
      RESTIC_ERSATZ_FEHLER: "1",
      ...appSkripte(),
      BACKUP_MELDEN: melden('echo "Melde für $RESTIC_REPOSITORY" >&2'),
    };
    const r = lauf(["backup.sh"], p, env);
    expect(r.stderr).toContain("Melde für rest:https://backup.example/app");
    expect(r.stdout + r.stderr).not.toContain("GEHEIM");
  });
});

describe("Stände anderer Hosts mit demselben Tag", () => {
  // Etwa Stände, die eine App vor dem Umstieg unter dem Hostnamen des Servers gesichert hat: Sie werden nach denselben
  // Fristen weniger (je Host gruppiert) und erscheinen in der Liste von restore.sh
  it("räumt Stände aller Hosts mit dem Tag auf, je Host gruppiert", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, { RESTORE_CHECK_DAYS: "0", ...appSkripte() });
    const forget = aufrufe(p).find((z) => z.startsWith("forget"));
    expect(forget).toContain("--tag app --group-by host,tags");
    expect(forget).not.toContain("--host");
  });

  it("listet in restore.sh ohne Argument die Stände aller Hosts mit dem Tag", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, { RESTORE_CHECK_DAYS: "0", ...appSkripte() });
    expect(lauf(["restore.sh"], p, appSkripte()).code).toBe(2);
    const liste = aufrufe(p).find((z) => z.startsWith("snapshots") && !z.includes("--json"));
    expect(liste).toBe("snapshots --tag app");
  });
});

describe("Tag der App (BACKUP_TAG)", () => {
  // Der Tag sagt, welche Stände einer App gehören; aufgeräumt wird alles mit diesem Tag. Mit einem Standard teilten sich
  // zwei Apps im selben Repository einen Tag, und die Fristen der einen löschten Stände der anderen
  it("ist Pflicht: ohne Tag scheitert der Lauf mit Grund im Status, bevor restic etwas sichert oder löscht", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { BACKUP_TAG: "", ...appSkripte() });
    expect(r.code).toBe(1);
    expect(status(p).lastRun).toMatchObject({ ok: false });
    expect(status(p).lastRun.message).toContain("BACKUP_TAG");
    expect(aufrufe(p).some((z) => z.startsWith("backup") || z.startsWith("forget"))).toBe(false);
  });

  it("hat im Image keinen Standardwert", () => {
    expect(readFileSync(new URL("../Containerfile", import.meta.url), "utf8")).not.toMatch(/BACKUP_TAG=/);
  });
});

describe("Für Apps wie Belegt", () => {
  it("holt im Test-Restore mit backup-holen einen ganzen Pfad aus dem Snapshot", () => {
    const p = umgebung();
    const pruefen = skript("app/pruefen-holen", `ziel="$(mktemp -d)"\nbackup-holen "${p.daten}" "$ziel"\necho "Beleg: $(cat "$ziel${p.daten}/beleg.txt")"`);
    lauf(["backup.sh"], p, { BACKUP_PATHS: p.daten, ...appSkripte(), BACKUP_PRUEFEN: pruefen });
    expect(status(p).lastRestoreCheck).toMatchObject({ ok: true, message: "Beleg: Beleg, 5% der Daten gelesen" });
  });

  it("backup-holen geht nur im Test-Restore und nur mit absoluten Pfaden", () => {
    const p = umgebung();
    const ohne = spawnSync("bash", [join(BIN, "backup-holen"), "/daten", "/tmp/x"], { encoding: "utf8", env: { PATH: process.env.PATH } });
    expect(ohne.status).toBe(2);
    const relativ = spawnSync("bash", [join(BIN, "backup-holen"), "daten", p.state], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, BACKUP_SNAPSHOT: "00000001" },
    });
    expect(relativ.status).toBe(2);
  });

  it("reicht in restore.sh weitere Argumente an das Skript der App weiter, ohne Shell", () => {
    const p = umgebung();
    const env = { ...appSkripte(), RESTORE_CHECK_DAYS: "0" };
    env.BACKUP_EINSPIELEN = skript("app/einspielen-args", 'printf "%s\\n" "$#" "$3" "$4" > "$PROTOKOLL/einspielen"');
    lauf(["backup.sh"], p, env);
    const r = lauf(["restore.sh", "latest", "--trotz-befunden", "$(touch x)"], p, env, "ja\n");
    expect(r.code, r.stderr).toBe(0);
    expect(readFileSync(join(p.protokoll, "einspielen"), "utf8")).toBe("4\n--trotz-befunden\n$(touch x)\n");
    expect(readdirSync(arbeit)).not.toContain("x");
  });

  it("wiederholt einen gescheiterten Test-Restore beim nächsten Backup, statt RESTORE_CHECK_DAYS zu warten", () => {
    const p = umgebung();
    lauf(["backup.sh"], p, appSkripte('echo "kaputt" >&2; exit 1'));
    expect(status(p).lastRestoreCheck.ok).toBe(false);
    lauf(["backup.sh"], p, appSkripte());
    expect(aufrufe(p).filter((z) => z.startsWith("check"))).toHaveLength(2);
    expect(status(p).lastRestoreCheck.ok).toBe(true);
    lauf(["backup.sh"], p, appSkripte());
    expect(aufrufe(p).filter((z) => z.startsWith("check"))).toHaveLength(2);
  });

  it("überspringt einen fehlenden Pfad mit ? davor und sichert die übrigen", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { BACKUP_PATHS: `?${join(arbeit, "gibt-es-nicht")} ${p.daten}`, RESTORE_CHECK_DAYS: "0", ...appSkripte() });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain("gibt-es-nicht fehlt, übersprungen");
    expect(readFileSync(join(p.repo, "snapshots/00000001", p.daten, "beleg.txt"), "utf8")).toBe("Beleg");
  });

  it("sichert einen vorhandenen Pfad mit ? davor und bricht bei einem fehlenden ohne ? weiter ab", () => {
    const p = umgebung();
    expect(lauf(["backup.sh"], p, { BACKUP_PATHS: `?${p.daten}`, RESTORE_CHECK_DAYS: "0", ...appSkripte() }).code).toBe(0);
    expect(existsSync(join(p.repo, "snapshots/00000001", p.daten, "beleg.txt"))).toBe(true);
    expect(lauf(["backup.sh"], p, { BACKUP_PATHS: join(arbeit, "gibt-es-nicht"), ...appSkripte() }).code).toBe(1);
  });

  it("Angriff: fehlen ohne BACKUP_ABLEGEN alle Pfade mit ?, zählt kein leeres Backup als Erfolg und räumt keine älteren Stände auf", () => {
    // Etwa ein Volume, das nach einem Update nicht eingehängt ist: Ein leerer Snapshot als Erfolg hielte den Healthcheck
    // grün, und restic forget --prune verdrängte nach den Fristen die letzten Stände mit Daten
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { BACKUP_PATHS: `?${join(arbeit, "nicht-eingehaengt")}`, RESTORE_CHECK_DAYS: "0" });
    expect(r.code).toBe(1);
    expect(status(p).lastRun).toMatchObject({ ok: false, message: expect.stringContaining("Nichts zu sichern") });
    expect(aufrufe(p).filter((z) => z.startsWith("backup") || z.startsWith("forget"))).toEqual([]);
  });

  it("bricht bei einem relativen Pfad auch mit ? davor ab, statt ihn zu überspringen", () => {
    const p = umgebung();
    const r = lauf(["backup.sh"], p, { BACKUP_PATHS: `?gibt-es-nicht ${p.daten}`, RESTORE_CHECK_DAYS: "0", ...appSkripte() });
    expect(r.code).toBe(1);
    expect(status(p).lastRun.message).toContain("gibt-es-nicht ist kein absoluter Pfad");
  });

  it("backup-holen scheitert, wenn der Pfad im Snapshot fehlt", () => {
    const p = umgebung();
    const pruefen = skript("app/pruefen-fehlt", `ziel="$(mktemp -d)"\nbackup-holen "${p.daten}/gibt-es-nicht" "$ziel"\necho "geholt"`);
    lauf(["backup.sh"], p, { BACKUP_PATHS: p.daten, ...appSkripte(), BACKUP_PRUEFEN: pruefen });
    expect(status(p).lastRestoreCheck.ok).toBe(false);
    expect(status(p).lastRestoreCheck.message).toContain("gibt-es-nicht");
  });
});
