# @speicherstadt/betrieb

What every app needs to run in operation, without a framework: a health answer with the real state, a consistent
copy of a SQLite database for the backup, and the backup image's status file read with a schema. For Bun
(`bun:sqlite`); `Request` and `Response` in, so it works in Hono, TanStack Start or plain `Bun.serve`.

| Module | Purpose |
| --- | --- |
| `health` | "live" and "ready" with the app's own checks, each with a time limit |
| `sqlite-snapshot` | A copy of a SQLite database while the app writes, with `VACUUM INTO`; function and command |
| `backup-status` | The status file of [`images/backup`](../../images/backup) (format 1): read, check, write |

Not in here (yet): migrations, a logger with redaction and the TLS check (#13) from the same line of
[PLAN.md](../../PLAN.md), and restic, the schedule and the container, which are the backup image's.
PostgreSQL dumps stay in the app (`pg_dump` in its `BACKUP_ABLEGEN`).

## Health

```ts
import { createHealth } from "@speicherstadt/betrieb/health";

const health = createHealth({
  checks: {
    database: () => db.query("select 1").get(),
    migrations: () => pendingMigrations() === 0,
  },
  timeoutMs: 2000, // per check, the default
});

app.get("/livez", () => health.live()); // 200 while the process answers
app.get("/readyz", () => health.ready()); // 200 or 503: {"status":"unavailable","checks":{"database":"timeout",…}}
```

A check passes unless it throws, rejects or returns `false`. Each state is `ok`, `failed` or `timeout`; the checks run
side by side, so the answer takes at most one limit. A check that hangs past its limit counts as `timeout`, and as long
as it still hangs, the next request waits on the same run instead of starting another one. The answer shows the names
the app gave its checks and nothing of their errors: a database error may hold the connection string. Both answers
carry `Cache-Control: no-store`. `health.check()` gives the same report without HTTP, for a command or a log.

## SQLite snapshot

```ts
import { writeSqliteSnapshot } from "@speicherstadt/betrieb/sqlite-snapshot";

const result = writeSqliteSnapshot("/data/app.db", "/var/lib/backup/stand/app.db");
// { ok: true, bytes: 73400320 } or { ok: false, error: "no-database" | "target-exists" | "damaged-copy" }
```

`VACUUM INTO` reads one snapshot through its own read-only connection: the copy holds one moment, never half a
transaction, and in WAL mode the app keeps writing ([SQLite](https://sqlite.org/lang_vacuum.html#vacuuminto)). The copy is written
next to the target, mode 0600, checked with `PRAGMA integrity_check`, and only then becomes the target. An existing
target is never replaced, also not one that appears while the copy is written. Errors of SQLite or the file system
(a file that is no database, a full disk) are thrown, and the half copy is removed. Taken from Kennwort.

The same as a command, for the backup image's `BACKUP_ABLEGEN` script or a manifest:

```sh
bun node_modules/@speicherstadt/betrieb/src/sqlite-snapshot-command.ts /data/app.db "$1/app.db"
# 0: written, the size on stdout; 1: not written, the reason on stderr; 2: wrong call
```

## Backup status

```ts
import { readBackupStatus } from "@speicherstadt/betrieb/backup-status";

const result = await readBackupStatus("/var/lib/backup/status.json");
if (result.ok) show(result.status.lastSuccess, result.status.lastRun?.ok);
else if (result.problem === "missing") show("backup never ran");
else log(result.problem); // "lastRun.ok: expected true or false"
```

The format is the image's ([README, "Statusdatei"](../../images/backup/README.md#statusdatei)): `format: 1`,
`enabled`, `target` (without credentials), `updatedAt`, `lastRun` (with `sizeBytes`), `lastSuccess`,
`lastRestoreCheck` and `lastRestoreCheckSuccess`, times in UTC. Strict where a wrong value would mislead (format,
times, `ok`); what the image has not written before its first run counts as `null`, and fields a newer image adds are
left out instead of refused. Every status file the image's tests produce is read with this schema
(`images/backup/test/ablauf.test.ts`), so the two cannot drift apart.

`parseBackupStatus` takes parsed JSON, `parseBackupStatusText` the file's text, and `formatBackupStatus` writes the
text and throws on a status no reader would take. Kontext's `status.json` of today is not format 1 (it has `state`,
`nextRun`, `warnGb` and `schedule` for its host control and no `format`); it is refused with
`format: expected 1 …` until Kontext uses the image.
