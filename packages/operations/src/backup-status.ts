/**
 * The status file of the backup image (`images/backup`, README "Statusdatei"), format 1: what the app, the
 * Steuerzentrale and a monitor read to say when the last backup and test restore ran. The image writes it with jq;
 * this is the same format for TypeScript, read strictly where a wrong value would mislead (`format`, times, `ok`) and
 * leniently where the image leaves a field out before its first run. Fields added later are kept out of the result
 * rather than refused, so an older reader still reads a newer file of the same format.
 */
import { readFile } from "node:fs/promises";

export type BackupRun = {
  start: string;
  end: string;
  ok: boolean;
  durationSeconds: number;
  /** Short snapshot ID, `null` when the run failed before restic made one */
  snapshot: string | null;
  /** At most 500 characters, without credentials */
  message: string;
};

export type BackupStatus = {
  format: 1;
  /** `false` without a target; earlier runs stay for information */
  enabled: boolean;
  /** Target without credentials, `null` when switched off */
  target: string | null;
  updatedAt: string;
  /** Last backup, a failed one too; `sizeBytes` is the size of what was backed up, not of the repository */
  lastRun: (BackupRun & { sizeBytes: number | null }) | null;
  /** End of the last successful backup */
  lastSuccess: string | null;
  /** Last test restore, a failed one too */
  lastRestoreCheck: BackupRun | null;
  /** End of the last test restore that passed */
  lastRestoreCheckSuccess: string | null;
};

export type BackupStatusResult = { ok: true; status: BackupStatus } | { ok: false; problem: string };

export const MESSAGE_LIMIT = 500;

// What the image writes (date -u +%Y-%m-%dT%H:%M:%SZ, jq todate), fractions of a second allowed
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

const PROBLEM = "BackupStatusProblem";

const fail = (path: string, expected: string): never => {
  throw Object.assign(new Error(`${path}: expected ${expected}`), { name: PROBLEM });
};

type Fields = Record<string, unknown>;

const object = (value: unknown, path: string): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : fail(path, "an object");

/** Only a time that exists: Date rolls 2026-02-30 over to March 2, so it must come back as it was written */
const existing = (value: string) => {
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 19) === value.slice(0, 19);
};

const time = (value: unknown, path: string): string =>
  typeof value === "string" && UTC_TIME.test(value) && existing(value) ? value : fail(path, "a time in UTC like 2026-12-07T03:15:40Z");

const boolean = (value: unknown, path: string): boolean => (typeof value === "boolean" ? value : fail(path, "true or false"));

const number = (value: unknown, path: string): number => (typeof value === "number" && Number.isFinite(value) ? value : fail(path, "a number"));

const text = (value: unknown, path: string, limit: number): string =>
  typeof value === "string" && value.length <= limit ? value : fail(path, `text of at most ${limit} characters`);

/** A field the image leaves out until it has a value counts as `null` */
const nullable = <T>(value: unknown, read: (value: unknown) => T): T | null => (value === undefined || value === null ? null : read(value));

const run = (value: unknown, path: string): BackupRun => {
  const fields = object(value, path);
  return {
    start: time(fields.start, `${path}.start`),
    end: time(fields.end, `${path}.end`),
    ok: boolean(fields.ok, `${path}.ok`),
    durationSeconds: number(fields.durationSeconds, `${path}.durationSeconds`),
    snapshot: nullable(fields.snapshot, (snapshot) => text(snapshot, `${path}.snapshot`, 64)),
    message: text(fields.message, `${path}.message`, MESSAGE_LIMIT),
  };
};

const sizeBytes = (value: unknown, path: string): number =>
  Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : fail(path, "a whole number of bytes");

const status = (value: unknown): BackupStatus => {
  const fields = object(value, "status");
  if (fields.format !== 1) fail("format", "1 (another program's status file, or a newer format)");
  return {
    format: 1,
    enabled: boolean(fields.enabled, "enabled"),
    target: nullable(fields.target, (target) => text(target, "target", 1000)),
    updatedAt: time(fields.updatedAt, "updatedAt"),
    lastRun: nullable(fields.lastRun, (last) => ({
      ...run(last, "lastRun"),
      sizeBytes: nullable(object(last, "lastRun").sizeBytes, (size) => sizeBytes(size, "lastRun.sizeBytes")),
    })),
    lastSuccess: nullable(fields.lastSuccess, (at) => time(at, "lastSuccess")),
    lastRestoreCheck: nullable(fields.lastRestoreCheck, (last) => run(last, "lastRestoreCheck")),
    lastRestoreCheckSuccess: nullable(fields.lastRestoreCheckSuccess, (at) => time(at, "lastRestoreCheckSuccess")),
  };
};

const attempt = (read: () => BackupStatus): BackupStatusResult => {
  try {
    return { ok: true, status: read() };
  } catch (error) {
    if (error instanceof Error && error.name === PROBLEM) return { ok: false, problem: error.message };
    throw error;
  }
};

/** The status from parsed JSON, or the first field that does not fit format 1 */
export const parseBackupStatus = (value: unknown): BackupStatusResult => attempt(() => status(value));

/** The status from the file's text */
export const parseBackupStatusText = (content: string): BackupStatusResult => {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { ok: false, problem: "status: not JSON" };
  }
  return parseBackupStatus(value);
};

/** The status file, `missing` when there is none yet (the backup container never ran) */
export const readBackupStatus = async (path: string): Promise<BackupStatusResult> => {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return { ok: false, problem: "missing" };
    throw error;
  }
  return parseBackupStatusText(content);
};

/** The status as the file's text; throws when it does not fit format 1, so nothing writes a file no reader takes */
export const formatBackupStatus = (value: BackupStatus): string => {
  const result = parseBackupStatus(value);
  if (!result.ok) throw new Error(`not a backup status: ${result.problem}`);
  return `${JSON.stringify(result.status)}\n`;
};
