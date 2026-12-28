/** Das Datum unter jeder Seite kommt aus git; ohne git oder Repository (Container, eingehängter Worktree) gibt es keines. */
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";

type Result = { status: number | null; stdout: string; stderr: string; error?: Error & { code?: string } };
type Run = (file: string) => Result;

const gitLog: Run = (file) =>
  spawnSync("git", ["log", "-1", "--format=%cI", "--", file], {
    cwd: dirname(file),
    encoding: "utf-8",
    // Die Meldungen sollen englisch bleiben, an ihnen hängt, was folgt
    env: { ...process.env, LC_ALL: "C" },
  });

let warned = false;

const without = (reason: string) => {
  if (!warned) console.warn(`[docs] ${reason}: Die Seiten stehen ohne Änderungsdatum da`);
  warned = true;
  return false as const;
};

/**
 * In einem flachen Klon (CI ohne `fetch-depth: 0`) trägt jede ältere Datei das Datum des ältesten geholten Commits. Ohne
 * git oder Repository: false, dort gibt es ohnehin keine Daten.
 */
export const isShallow = (dir: string) => spawnSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: dir, encoding: "utf-8" }).stdout?.trim() === "true";

/** Datum des letzten Commits der Datei; ohne Commit (neue Seite beim Schreiben) keines. */
export const lastCommit = (file: string, run: Run = gitLog): Date | false => {
  const { status, stdout, stderr, error } = run(file);
  if (error?.code === "ENOENT") return without("git fehlt");
  if (status !== 0 && /not a git repository/i.test(stderr)) return without("kein git-Repository");
  if (status !== 0) throw new Error(`git log ${file}: ${error?.message ?? stderr}`);
  return stdout.trim() ? new Date(stdout.trim()) : false;
};
