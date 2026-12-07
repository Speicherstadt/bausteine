import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { type BackupStatus, formatBackupStatus, parseBackupStatus, parseBackupStatusText, readBackupStatus } from "./backup-status.ts";

// The example in images/backup/README.md, "Statusdatei"
const EXAMPLE = {
  format: 1,
  enabled: true,
  target: "rest:https://backup.example/app",
  updatedAt: "2026-12-07T03:16:02Z",
  lastRun: {
    start: "2026-12-07T03:15:00Z",
    end: "2026-12-07T03:15:40Z",
    ok: true,
    durationSeconds: 40,
    sizeBytes: 73400320,
    snapshot: "a1b2c3d4",
    message: "1532 Dateien",
  },
  lastSuccess: "2026-12-07T03:15:40Z",
  lastRestoreCheck: {
    start: "2026-12-07T03:15:41Z",
    end: "2026-12-07T03:16:02Z",
    ok: true,
    durationSeconds: 21,
    snapshot: "a1b2c3d4",
    message: "Dump eingespielt, 3 Notizen, 5% der Daten gelesen",
  },
  lastRestoreCheckSuccess: "2026-12-07T03:16:02Z",
};

// Kontext's status.json today (server/company/backup-schema.ts, written by deploy/backup-control.sh on the host)
const KONTEXT = {
  state: "idle",
  updatedAt: "2026-12-07T03:16:02Z",
  lastRun: { start: "2026-12-07T03:00:00Z", end: "2026-12-07T03:15:40Z", ok: true, message: "backup ok" },
  sizeBytes: 1073741824,
  warnGb: 8,
  nextRun: "2026-12-08T03:00:00Z",
  target: "s3:https://s3.example/kontext",
  schedule: { enabled: true, time: "03:00" },
};

const failing = (value: unknown) => {
  const result = parseBackupStatus(value);
  return result.ok ? "read without problem" : result.problem;
};

describe("parseBackupStatus", () => {
  test("reads the example of the image's README as it is", () => {
    expect(parseBackupStatus(EXAMPLE)).toEqual({ ok: true, status: EXAMPLE });
  });

  test("names where Kontext's status file of today differs instead of misreading it", () => {
    expect(failing(KONTEXT)).toBe("format: expected 1 (another program's status file, or a newer format)");
  });

  test("before the first run: what the image has not written yet counts as null", () => {
    const result = parseBackupStatus({
      format: 1,
      enabled: true,
      target: "rest:https://backup.example/app",
      updatedAt: "2026-12-07T03:00:00Z",
      lastRun: null,
      lastSuccess: null,
      lastRestoreCheck: null,
    });
    expect(result).toMatchObject({ ok: true, status: { lastRun: null, lastRestoreCheckSuccess: null } });
  });

  test("switched off: no target, earlier runs stay", () => {
    const result = parseBackupStatus({ ...EXAMPLE, enabled: false, target: null });
    expect(result).toMatchObject({ ok: true, status: { enabled: false, target: null, lastRun: { ok: true } } });
  });

  test("a failed run before restic made a snapshot, and without a size", () => {
    const lastRun = { ...EXAMPLE.lastRun, ok: false, snapshot: null, message: "RESTIC_PASSWORD fehlt" };
    const { sizeBytes: _, ...withoutSize } = lastRun;
    expect(parseBackupStatus({ ...EXAMPLE, lastRun: withoutSize })).toMatchObject({
      ok: true,
      status: { lastRun: { ok: false, snapshot: null, sizeBytes: null } },
    });
  });

  test("fields a newer image adds are left out, not refused", () => {
    const result = parseBackupStatus({ ...EXAMPLE, nextRun: "2026-12-08T03:00:00Z" });
    expect(result.ok).toBe(true);
    expect(result.ok && "nextRun" in result.status).toBe(false);
  });

  test.each([
    [{ ...EXAMPLE, format: 2 }, "format: expected 1"],
    [{ ...EXAMPLE, enabled: "yes" }, "enabled: expected true or false"],
    [{ ...EXAMPLE, updatedAt: "07.12.2026 03:16" }, "updatedAt: expected a time in UTC"],
    [{ ...EXAMPLE, lastSuccess: "2026-12-07T03:15:40+01:00" }, "lastSuccess: expected a time in UTC"],
    [{ ...EXAMPLE, lastSuccess: "2026-13-45T99:99:99Z" }, "lastSuccess: expected a time in UTC"],
    [{ ...EXAMPLE, lastSuccess: "2026-02-30T03:15:40Z" }, "lastSuccess: expected a time in UTC"],
    [{ ...EXAMPLE, lastSuccess: "2026-12-07T24:00:00Z" }, "lastSuccess: expected a time in UTC"],
    [{ ...EXAMPLE, lastRun: { ...EXAMPLE.lastRun, ok: "true" } }, "lastRun.ok: expected true or false"],
    [{ ...EXAMPLE, lastRun: { ...EXAMPLE.lastRun, sizeBytes: -1 } }, "lastRun.sizeBytes: expected a whole number"],
    [{ ...EXAMPLE, lastRun: { ...EXAMPLE.lastRun, message: "x".repeat(501) } }, "lastRun.message: expected text"],
    [{ ...EXAMPLE, lastRestoreCheck: { ...EXAMPLE.lastRestoreCheck, end: undefined } }, "lastRestoreCheck.end"],
    [{ ...EXAMPLE, lastRestoreCheck: [] }, "lastRestoreCheck: expected an object"],
    [[EXAMPLE], "status: expected an object"],
    [null, "status: expected an object"],
  ])("names the first field that does not fit (%#)", (value, problem) => {
    expect(failing(value)).toContain(problem);
  });

  test.each([
    [{ ...EXAMPLE, target: 42 }, "target: expected text"],
    [{ ...EXAMPLE, target: "x".repeat(1001) }, "target: expected text"],
    [{ ...EXAMPLE, lastRun: { ...EXAMPLE.lastRun, snapshot: 12345678 } }, "lastRun.snapshot: expected text"],
    [{ ...EXAMPLE, lastRestoreCheck: { ...EXAMPLE.lastRestoreCheck, snapshot: "a".repeat(65) } }, "lastRestoreCheck.snapshot: expected text"],
    [{ ...EXAMPLE, lastRestoreCheckSuccess: "2026-12-07T04:16:02+01:00" }, "lastRestoreCheckSuccess: expected a time in UTC"],
  ])("checks the later fields too, not only the first ones (%#)", (value, problem) => {
    expect(failing(value)).toContain(problem);
  });
});

describe("parseBackupStatusText", () => {
  test("a cut-off file is no status", () => {
    expect(parseBackupStatusText('{"format":1,"lastRun":null}\n{"form')).toEqual({
      ok: false,
      problem: "status: not JSON",
    });
  });
});

describe("readBackupStatus", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  test("reads the file, and says missing before the backup container ever ran", async () => {
    dir = mkdtempSync(join(tmpdir(), "operations-status-"));
    const path = join(dir, "status.json");
    expect(await readBackupStatus(path)).toEqual({ ok: false, problem: "missing" });
    writeFileSync(path, `${JSON.stringify(EXAMPLE)}\n`);
    expect(await readBackupStatus(path)).toEqual({ ok: true, status: EXAMPLE });
  });
});

describe("formatBackupStatus", () => {
  test("writes what parseBackupStatus reads back unchanged", () => {
    const text = formatBackupStatus(EXAMPLE as BackupStatus);
    expect(text.endsWith("\n")).toBe(true);
    expect(parseBackupStatusText(text)).toEqual({ ok: true, status: EXAMPLE });
  });

  test("refuses a status no reader would take", () => {
    expect(() => formatBackupStatus({ ...(EXAMPLE as BackupStatus), updatedAt: "now" })).toThrow("not a backup status: updatedAt");
  });
});
