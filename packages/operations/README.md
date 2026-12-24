# @speicherstadt/operations

What every app needs to run in operation, without a framework: a health answer with the real state, a consistent
copy of a SQLite database for the backup, and the backup image's status file read with a schema. For Bun
(`bun:sqlite`); `Response` out, so it works in Hono, TanStack Start or plain `Bun.serve`.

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
import { createHealth } from "@speicherstadt/operations/health";

const health = createHealth({
  checks: {
    database: () => db.query("select count(*) from sqlite_schema").get(), // reads the file; "select 1" does not
    migrations: () => pendingMigrations() === 0,
  },
  timeoutMs: 2000, // per check, the default
});

app.get("/livez", () => health.live()); // 200 while the process answers
app.get("/readyz", () => health.ready()); // 200 or 503: {"status":"unavailable","checks":{"database":"timeout",…}}
```

A check passes unless it throws, rejects or returns `false`. Each state is `ok`, `failed` or `timeout`; the checks run
side by side, so the answer takes at most one limit. A check that hangs past its limit counts as `timeout`, and as
long as it still hangs, the next request waits on the same run instead of starting another one. After 30 seconds (or
the limit, if that is longer) a hanging run is given up and the next request starts the check anew, so ready turns
green again without a restart; the package cannot cancel the old run, so give the check a timeout of its own where the
driver has one. The answer shows the names the app gave its checks and nothing of their errors: a database error may
hold the connection string. Both answers carry `Cache-Control: no-store`. `health.check()` gives the same report
without HTTP, for a command or a log.

The limit only covers checks that wait (a promise). A synchronous one, like the `bun:sqlite` query above, blocks the
process, "live" included, until it returns, and then counts by its result: give it a limit of its own, for SQLite a
short `PRAGMA busy_timeout`.

## SQLite snapshot

```ts
import { writeSqliteSnapshot } from "@speicherstadt/operations/sqlite-snapshot";

const result = writeSqliteSnapshot("/data/app.db", "/var/lib/backup/stand/app.db");
// { ok: true, bytes: 73400320 } or { ok: false, error: "no-database" | "target-exists" | "damaged-copy" }
```

`VACUUM INTO` reads one snapshot through its own read-only connection: the copy holds one moment, never half a
transaction, and in WAL mode the app keeps writing ([SQLite](https://sqlite.org/lang_vacuum.html#vacuuminto)). The copy is written
next to the target, mode 0600, checked with `PRAGMA integrity_check`, and only then becomes the target. An existing
target is never replaced, also not one that appears while the copy is written. Errors of SQLite or the file system
(a file that is no database, a full disk) are thrown, and the half copy is removed. Taken from Kennwort.

A write lock of the app is waited out for up to 5 seconds; after that `database is locked` is thrown. That is enough
for short writes. An app that writes without pause and does not use WAL mode can still make the copy fail: switch it
to WAL mode or try again.

`writeSqliteSnapshot` is synchronous: called inside the app, it blocks the app while it copies and waits. An exclusive
lock the same process holds cannot be released meanwhile, so the copy fails with `database is locked`. In a running
app, start the command below as its own process.

A process killed in the middle (SIGTERM, SIGKILL) cannot clean up: `<target>.partial-*` stays behind, mode 0600, and
never becomes the target. Whoever stops the command removes it; the backup image clears its own directory.

The same as a command, for the backup image's `BACKUP_ABLEGEN` script or a manifest:

```sh
bun node_modules/@speicherstadt/operations/src/sqlite-snapshot-command.ts /data/app.db "$1/app.db"
# 0: written, the size on stdout; 1: not written, the reason on stderr; 2: wrong call
```

## Backup status

```ts
import { readBackupStatus } from "@speicherstadt/operations/backup-status";

const result = await readBackupStatus("/var/lib/backup/status.json");
if (result.ok) show(result.status.lastSuccess, result.status.lastRun?.ok);
else if (result.problem === "missing") show("backup never ran");
else log(result.problem); // "lastRun.ok: expected true or false"
```

The format is the image's ([README, "Statusdatei"](../../images/backup/README.md#statusdatei)). Strict where a
wrong value would mislead (format, times in UTC, `ok`); what the image has not written before its first run counts
as `null`, and fields a newer image adds are left out instead of refused.

`parseBackupStatus` takes parsed JSON, `parseBackupStatusText` the file's text, and `formatBackupStatus` writes the
text and throws on a status no reader would take. Kontext's `status.json` of today is not format 1; it is refused
with `format: expected 1 …` until Kontext uses the image.
