/**
 * A consistent copy of a SQLite database while the app keeps writing to it. `VACUUM INTO` reads one snapshot
 * through its own read-only connection, so the copy holds one moment, never half a transaction, and in WAL mode the
 * app is not held up (https://sqlite.org/lang_vacuum.html#vacuuminto). The copy is written next to the target under
 * another name, checked with `PRAGMA integrity_check`, and only then linked to the target, which fails if the target
 * exists: a target is always a whole copy and never replaced. Taken from Kennwort (`operations/backup.ts`).
 */
import { Database } from "bun:sqlite";
import { closeSync, existsSync, linkSync, mkdirSync, openSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";

/** How long to wait for a write lock of the app before `database is locked` is thrown */
const LOCK_WAIT_MS = 5000;

export type SnapshotError = "no-database" | "target-exists" | "damaged-copy";

export type SnapshotResult = { ok: true; bytes: number } | { ok: false; error: SnapshotError };

export type SnapshotDeps = {
  /** Checks the copy before it becomes the target; only tests pass another, to act in between */
  isIntact?: (path: string) => boolean;
};

/** True when SQLite reads the file as a whole, undamaged database */
export const isIntact = (path: string) => {
  try {
    const db = new Database(path, { readonly: true });
    try {
      const rows = db.query("PRAGMA integrity_check").all() as { integrity_check: string }[];
      return rows.length === 1 && rows[0]?.integrity_check === "ok";
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
};

const randomSuffix = () => Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex");

const isCode = (error: unknown, code: string) => typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;

/**
 * Writes a copy of `database` to `target`, mode 0600. Missing directories of the target are created with mode 0700.
 * Errors of the file system or of SQLite (a file that is no database, a full disk) are thrown; the half-written copy
 * is removed either way.
 */
export const writeSqliteSnapshot = (database: string, target: string, deps: SnapshotDeps = {}): SnapshotResult => {
  if (database === ":memory:" || database === "" || !existsSync(database)) return { ok: false, error: "no-database" };
  if (existsSync(target)) return { ok: false, error: "target-exists" };
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const partial = `${target}.partial-${randomSuffix()}`;
  try {
    // Created empty, exclusively and 0600 before SQLite writes into it (it accepts an empty target), so no umask
    // makes the copy readable by others
    closeSync(openSync(partial, "wx", 0o600));
    const source = new Database(database, { readonly: true });
    try {
      source.exec(`PRAGMA busy_timeout = ${LOCK_WAIT_MS}`);
      source.query("VACUUM INTO ?").run(partial);
    } finally {
      source.close();
    }
    if (!(deps.isIntact ?? isIntact)(partial)) return { ok: false, error: "damaged-copy" };
    try {
      // A link, unlike a rename, never replaces a target that appeared in the meantime
      linkSync(partial, target);
    } catch (error) {
      if (isCode(error, "EEXIST")) return { ok: false, error: "target-exists" };
      throw error;
    }
    return { ok: true, bytes: statSync(target).size };
  } finally {
    rmSync(partial, { force: true });
    // SQLite leaves the copy's journal behind when writing fails, such as on a full disk
    rmSync(`${partial}-journal`, { force: true });
  }
};
