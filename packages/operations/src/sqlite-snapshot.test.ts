import { Database } from "bun:sqlite";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runSnapshotCommand } from "./sqlite-snapshot-command.ts";
import { isIntact, writeSqliteSnapshot } from "./sqlite-snapshot.ts";

let dir: string;
let database: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "operations-snapshot-"));
  database = join(dir, "app.db");
  const db = new Database(database);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("CREATE TABLE entry (id INTEGER PRIMARY KEY, pair INTEGER NOT NULL)");
  db.exec("INSERT INTO entry (pair) VALUES (0), (0)");
  db.close();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const count = (path: string) => {
  const db = new Database(path, { readonly: true });
  try {
    return (db.query("SELECT count(*) AS n FROM entry").get() as { n: number }).n;
  } finally {
    db.close();
  }
};

// Writes two rows per transaction until stopped; a copy with an odd count would hold half a transaction
const WRITER = `
  const { Database } = require("bun:sqlite");
  const db = new Database(process.argv[1]);
  db.exec("PRAGMA busy_timeout = 5000");
  const insert = db.prepare("INSERT INTO entry (pair) VALUES (?), (?)");
  const pair = db.transaction((n) => insert.run(n, n));
  console.log("writing");
  for (let n = 1; ; n += 1) pair(n);
`;

// Holds the write lock for 300 ms
const LOCKER = `
  const { Database } = require("bun:sqlite");
  const db = new Database(process.argv[1]);
  db.exec("CREATE TABLE entry (id INTEGER PRIMARY KEY)");
  db.exec("BEGIN EXCLUSIVE; INSERT INTO entry DEFAULT VALUES");
  console.log("locked");
  setTimeout(() => { db.exec("COMMIT"); db.close(); }, 300);
`;

describe("writeSqliteSnapshot", () => {
  test("while another process writes, every copy passes integrity_check and holds whole transactions", async () => {
    const writer = spawn("bun", ["-e", WRITER, database], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      await new Promise<void>((resolve, reject) => {
        writer.stdout.once("data", () => resolve());
        writer.once("error", reject);
        writer.once("exit", (code) => reject(new Error(`writer ended with ${code}`)));
      });
      const counts: number[] = [];
      for (let copy = 0; copy < 5; copy += 1) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        const target = join(dir, "backup", `copy-${copy}.db`);
        expect(writeSqliteSnapshot(database, target)).toEqual({ ok: true, bytes: statSync(target).size });
        expect(isIntact(target)).toBe(true);
        counts.push(count(target));
      }
      expect(counts.every((n) => n % 2 === 0)).toBe(true);
      expect(counts.at(-1)).toBeGreaterThan(counts[0] ?? 0);
    } finally {
      writer.kill();
    }
  });

  test("a short write lock of the app is waited out", async () => {
    const locked = join(dir, "rollback.db"); // rollback journal, SQLite's default: a writer keeps readers out
    const app = spawn("bun", ["-e", LOCKER, locked], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      await new Promise<void>((resolve, reject) => {
        app.stdout.once("data", () => resolve());
        app.once("error", reject);
        app.once("exit", (code) => reject(new Error(`locker ended with ${code}`)));
      });
      const target = join(dir, "copy.db");
      expect(writeSqliteSnapshot(locked, target).ok).toBe(true);
      expect(count(target)).toBe(1);
    } finally {
      app.kill();
    }
  });

  test("an existing target is not overwritten", () => {
    const target = join(dir, "copy.db");
    writeFileSync(target, "earlier copy");
    expect(writeSqliteSnapshot(database, target)).toEqual({ ok: false, error: "target-exists" });
    expect(readFileSync(target, "utf8")).toBe("earlier copy");
  });

  test("a target that appears while the copy is written is not overwritten either", () => {
    const target = join(dir, "copy.db");
    const result = writeSqliteSnapshot(database, target, {
      isIntact: (path) => {
        writeFileSync(target, "written in between");
        return isIntact(path);
      },
    });
    expect(result).toEqual({ ok: false, error: "target-exists" });
    expect(readFileSync(target, "utf8")).toBe("written in between");
    expect(readdirSync(dir).filter((name) => name.includes(".partial-"))).toEqual([]);
  });

  test("a damaged copy never becomes the target", () => {
    const target = join(dir, "copy.db");
    expect(writeSqliteSnapshot(database, target, { isIntact: () => false })).toEqual({
      ok: false,
      error: "damaged-copy",
    });
    expect(readdirSync(dir).filter((name) => name.startsWith("copy.db"))).toEqual([]);
  });

  test("Angriff: the copy is readable by its owner only, whatever the umask", () => {
    const previous = process.umask(0);
    try {
      const target = join(dir, "new", "copy.db");
      expect(writeSqliteSnapshot(database, target).ok).toBe(true);
      expect(statSync(target).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, "new")).mode & 0o777).toBe(0o700);
    } finally {
      process.umask(previous);
    }
  });

  test("a missing database or :memory: writes nothing", () => {
    const target = join(dir, "copy.db");
    for (const source of [join(dir, "missing.db"), ":memory:", ""]) {
      expect(writeSqliteSnapshot(source, target)).toEqual({ ok: false, error: "no-database" });
    }
    expect(readdirSync(dir)).not.toContain("copy.db");
  });

  test("a file that is no database throws and leaves no half copy", () => {
    const notADatabase = join(dir, "notes.txt");
    writeFileSync(notADatabase, "not a database, but long enough to be read as one ".repeat(20));
    expect(() => writeSqliteSnapshot(notADatabase, join(dir, "copy.db"))).toThrow();
    expect(readdirSync(dir).filter((name) => name.startsWith("copy.db"))).toEqual([]);
  });
});

describe("sqlite-snapshot command", () => {
  const run = (args: string[]) => {
    const lines = { out: [] as string[], err: [] as string[] };
    const code = runSnapshotCommand(args, {
      out: (line) => lines.out.push(line),
      err: (line) => lines.err.push(line),
    });
    return { code, ...lines };
  };

  test("writes the copy and says how big it is", () => {
    const target = join(dir, "copy.db");
    const result = run([database, target]);
    expect(result.code).toBe(0);
    expect(result.out).toEqual([`${statSync(target).size} bytes written to ${target}`]);
  });

  test("exit code 1 with the reason when no copy was written", () => {
    const target = join(dir, "copy.db");
    writeFileSync(target, "x");
    expect(run([database, target])).toEqual({
      code: 1,
      out: [],
      err: ["sqlite-snapshot: the target exists already; it is never replaced"],
    });
    expect(run([join(dir, "missing.db"), join(dir, "other.db")]).code).toBe(1);
  });

  test("exit code 2 for a wrong call", () => {
    for (const args of [[], [database], [database, "a", "b"]]) expect(run(args).code).toBe(2);
  });

  test("a full disk leaves nothing next to the target", () => {
    const db = new Database(database);
    db.exec("CREATE TABLE big (b BLOB)");
    db.exec("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 5000) INSERT INTO big SELECT randomblob(1000) FROM c");
    db.close();
    const out = join(dir, "out");
    mkdirSync(out);
    // A file size limit of about 1 MB in place of a full disk: writing fails in the middle of the copy
    const program = join(import.meta.dirname, "sqlite-snapshot-command.ts");
    const limited = `trap '' XFSZ; ulimit -f 1000; exec bun "$@"`;
    const result = spawnSync("bash", ["-c", limited, "-", program, database, join(out, "copy.db")], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(readdirSync(out)).toEqual([]);
  });

  test("runs as a program with bun", () => {
    const target = join(dir, "copy.db");
    const program = join(import.meta.dirname, "sqlite-snapshot-command.ts");
    const result = spawnSync("bun", [program, database, target], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(isIntact(target)).toBe(true);
    expect(spawnSync("bun", [program], { encoding: "utf8" }).status).toBe(2);
  });
});
