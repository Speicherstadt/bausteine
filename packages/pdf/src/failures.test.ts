import { describe, expect, it } from "vitest";
import { createFailures } from "./failures.ts";
import type { Job } from "./protocol.ts";

const info: Job = { op: "info", maxPages: 200 };
const image = (page: number, width: number): Job => ({ op: "image", page, width, maxPixels: 16_000_000 });
const text = (page: number): Job => ({ op: "text", page, maxWords: 20_000 });

/** A clock the test moves */
function clock(): { now: () => number; pass: (ms: number) => void } {
  let time = 1_000_000;
  return { now: () => time, pass: (ms) => (time += ms) };
}

describe("failures the reader remembers", () => {
  it("remembers a failure for the job it was asked for: the same page in another width or as text is another job", () => {
    const failures = createFailures(10, 60_000);
    failures.note("doc", image(2, 600), "memory");
    expect(failures.find("doc", image(2, 600))).toBe("memory");
    expect([image(2, 1000), image(1, 600), text(2), info].map((job) => failures.find("doc", job))).toEqual([undefined, undefined, undefined, undefined]);
    expect(failures.find("other", image(2, 600))).toBeUndefined();
  });

  it("remembers a password and a file that is too large for the whole document, whatever is asked of it", () => {
    const failures = createFailures(10, 60_000);
    failures.note("locked", info, "password");
    failures.note("big", text(1), "too-large");
    expect([info, image(1, 600), text(3)].map((job) => failures.find("locked", job))).toEqual(["password", "password", "password"]);
    expect([info, image(1, 600), text(3)].map((job) => failures.find("big", job))).toEqual(["too-large", "too-large", "too-large"]);
  });

  it("forgets a time limit after a while, and nothing else: the machine may only have been busy", () => {
    const time = clock();
    const failures = createFailures(10, 60_000, time.now);
    failures.note("slow", text(1), "timeout");
    failures.note("broken", info, "unreadable");
    time.pass(59_999);
    expect(failures.find("slow", text(1))).toBe("timeout");
    time.pass(1);
    expect(failures.find("slow", text(1))).toBeUndefined();
    time.pass(365 * 24 * 3_600_000);
    expect(failures.find("broken", info)).toBe("unreadable");
  });

  it("does not remember what says nothing about the document: a worker that ended, a closed reader, too many waiting", () => {
    const failures = createFailures(10, 60_000);
    for (const code of ["crashed", "closed", "busy"] as const) failures.note("doc", info, code);
    expect(failures.find("doc", info)).toBeUndefined();
  });

  it("Angriff: more failures than it may remember: the oldest is forgotten, the list does not grow", () => {
    const failures = createFailures(2, 60_000);
    failures.note("a", info, "unreadable");
    failures.note("b", info, "unreadable");
    failures.note("c", info, "unreadable");
    expect(["a", "b", "c"].map((key) => failures.find(key, info))).toEqual([undefined, "unreadable", "unreadable"]);
    // Noted again, a failure is the newest
    failures.note("b", info, "unreadable");
    failures.note("d", info, "unreadable");
    expect(["b", "c", "d"].map((key) => failures.find(key, info))).toEqual(["unreadable", undefined, "unreadable"]);
  });

  it("Angriff: a key built to look like another document and job does not answer for it", () => {
    const failures = createFailures(10, 60_000);
    failures.note('doc","image",2,600]', info, "unreadable");
    failures.note("doc", info, "password");
    expect(failures.find("doc", image(2, 600))).toBe("password");
    expect(failures.find('doc"', info)).toBeUndefined();
  });

  it("remembers nothing with a limit of zero", () => {
    const failures = createFailures(0, 60_000);
    failures.note("doc", info, "unreadable");
    expect(failures.find("doc", info)).toBeUndefined();
  });
});
