#!/usr/bin/env bun
/**
 * `sqlite-snapshot <database> <target>`: the copy of `writeSqliteSnapshot` as a command, for a backup script (the
 * backup image's BACKUP_ABLEGEN) or a manifest. Exit code 0 with the size on stdout, 1 when no copy was written,
 * 2 for a wrong call.
 */
import { type SnapshotError, writeSqliteSnapshot } from "./sqlite-snapshot.ts";

export type CommandOutput = { out: (line: string) => void; err: (line: string) => void };

const REASONS: Record<SnapshotError, string> = {
  "no-database": "the database does not exist",
  "target-exists": "the target exists already; it is never replaced",
  "damaged-copy": "the copy failed PRAGMA integrity_check",
};

export const runSnapshotCommand = (args: readonly string[], output: CommandOutput): number => {
  const [database, target, ...rest] = args;
  if (!database || !target || rest.length > 0) {
    output.err("usage: sqlite-snapshot <database> <target>");
    return 2;
  }
  try {
    const result = writeSqliteSnapshot(database, target);
    if (!result.ok) {
      output.err(`sqlite-snapshot: ${REASONS[result.error]}`);
      return 1;
    }
    output.out(`${result.bytes} bytes written to ${target}`);
    return 0;
  } catch (error) {
    output.err(`sqlite-snapshot: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
};

if (import.meta.main) {
  process.exitCode = runSnapshotCommand(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}
