import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { lastCommit } from "./git.ts";

const result = (more: object) => () => ({ status: 0, stdout: "", stderr: "", ...more });
const log = vi.spyOn(console, "warn").mockImplementation(() => {});
afterEach(() => log.mockClear());

test("das Datum des letzten Commits, ohne Commit keines", () => {
  expect(lastCommit("/x/a.md", result({ stdout: "2026-01-02T03:04:05+00:00\n" }))).toEqual(new Date("2026-01-02T03:04:05Z"));
  expect(lastCommit("/x/a.md", result({}))).toBe(false);
});

test("kein Repository: kein Datum und einmal ein Hinweis", () => {
  const dir = mkdtempSync(join(tmpdir(), "docs-git-"));
  try {
    writeFileSync(join(dir, "a.md"), "x");
    expect([lastCommit(join(dir, "a.md")), lastCommit(join(dir, "a.md"))]).toEqual([false, false]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain("Änderungsdatum");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("git fehlt ganz: kein Datum", () => {
  const missing = result({ status: null, error: Object.assign(new Error("spawnSync git ENOENT"), { code: "ENOENT" }) });
  expect(lastCommit("/x/a.md", missing)).toBe(false);
});

test("ein anderer Fehler von git bricht ab und nennt ihn", () => {
  const dubious = result({ status: 128, stderr: "fatal: detected dubious ownership in repository" });
  expect(() => lastCommit("/x/a.md", dubious)).toThrow("dubious ownership");
  const denied = result({ status: null, error: Object.assign(new Error("spawnSync git EACCES"), { code: "EACCES" }) });
  expect(() => lastCommit("/x/a.md", denied)).toThrow("EACCES");
});
