import { afterEach, describe, expect, test, vi } from "vitest";
import { createHealth } from "./health.ts";

afterEach(() => {
  vi.useRealTimers();
});

const never = () => new Promise<never>(() => {});

describe("createHealth", () => {
  test("ready is 200 with every check ok, and the answer is never cached", async () => {
    const health = createHealth({ checks: { database: () => true, migrations: async () => undefined } });
    const answer = await health.ready();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(await answer.json()).toEqual({ status: "ok", checks: { database: "ok", migrations: "ok" } });
  });

  test("a check that hangs makes ready red after its limit, while live stays green", async () => {
    vi.useFakeTimers();
    const health = createHealth({ checks: { database: never, mail: () => true }, timeoutMs: 500 });
    const answer = health.ready();
    await vi.advanceTimersByTimeAsync(500);
    const ready = await answer;
    expect(ready.status).toBe(503);
    expect(await ready.json()).toEqual({ status: "unavailable", checks: { database: "timeout", mail: "ok" } });
    const live = health.live();
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: "ok" });
  });

  test("Angriff: the error of a failed check never reaches the answer", async () => {
    const health = createHealth({
      checks: {
        database: () => {
          throw new Error("connect postgres://app:geheim@db:5432/app failed");
        },
        mail: async () => Promise.reject(new Error("smtp password=geheim rejected")),
        queue: () => false,
      },
    });
    const answer = await health.ready();
    const text = await answer.text();
    expect(answer.status).toBe(503);
    expect(text).not.toContain("geheim");
    expect(text).not.toContain("postgres");
    expect(JSON.parse(text)).toEqual({
      status: "unavailable",
      checks: { database: "failed", mail: "failed", queue: "failed" },
    });
  });

  test("a check still hanging is not started again by the next request", async () => {
    vi.useFakeTimers();
    let started = 0;
    const health = createHealth({
      checks: {
        database: () => {
          started += 1;
          return never();
        },
      },
      timeoutMs: 100,
    });
    for (let poll = 0; poll < 3; poll += 1) {
      const report = health.check();
      await vi.advanceTimersByTimeAsync(100);
      expect((await report).checks.database).toBe("timeout");
    }
    expect(started).toBe(1);
  });

  test("a hanging check is not started again before 30 seconds have passed", async () => {
    vi.useFakeTimers();
    let started = 0;
    const health = createHealth({
      checks: {
        database: () => {
          started += 1;
          return never();
        },
      },
      timeoutMs: 100,
    });
    const poll = async () => {
      const report = health.check();
      await vi.advanceTimersByTimeAsync(100);
      await report;
    };
    await poll();
    await vi.advanceTimersByTimeAsync(29_800);
    await poll();
    expect(started).toBe(1);
  });

  test("a check that never settles is started anew after a while, so ready turns green again without a restart", async () => {
    vi.useFakeTimers();
    let started = 0;
    const health = createHealth({ checks: { database: () => (++started === 1 ? never() : true) }, timeoutMs: 100 });
    const first = health.check();
    await vi.advanceTimersByTimeAsync(100);
    expect((await first).checks.database).toBe("timeout");
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await health.check()).checks.database).toBe("ok");
    expect(started).toBe(2);
  });

  test("a given-up run that settles late does not displace the one that replaced it", async () => {
    vi.useFakeTimers();
    const settle: (() => void)[] = [];
    const health = createHealth({ checks: { database: () => new Promise<void>((resolve) => settle.push(resolve)) }, timeoutMs: 100 });
    const poll = async () => {
      const report = health.check();
      await vi.advanceTimersByTimeAsync(100);
      return (await report).checks.database;
    };
    await poll();
    await vi.advanceTimersByTimeAsync(30_000);
    await poll();
    settle[0]?.();
    expect(await poll()).toBe("timeout");
    expect(settle).toHaveLength(2);
  });

  test("a check that hangs is not given up before its own limit, however long that is", async () => {
    vi.useFakeTimers();
    let started = 0;
    const health = createHealth({
      checks: {
        database: () => {
          started += 1;
          return never();
        },
      },
      timeoutMs: 60_000,
    });
    const first = health.check();
    await vi.advanceTimersByTimeAsync(40_000);
    const second = health.check();
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all([first, second]);
    expect(started).toBe(1);
  });

  test("a check that finished runs again on the next request", async () => {
    let calls = 0;
    const health = createHealth({ checks: { database: () => (calls += 1) } });
    await health.check();
    await health.check();
    expect(calls).toBe(2);
  });

  test("checks run side by side, so the answer takes one limit, not the sum", async () => {
    vi.useFakeTimers();
    const health = createHealth({ checks: { a: never, b: never, c: never }, timeoutMs: 1000 });
    const report = health.check();
    await vi.advanceTimersByTimeAsync(1000);
    expect((await report).checks).toEqual({ a: "timeout", b: "timeout", c: "timeout" });
  });

  test("without checks ready is green: the process answers", async () => {
    expect((await createHealth({ checks: {} }).ready()).status).toBe(200);
  });

  test("a limit that is not a positive number is refused", () => {
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createHealth({ checks: {}, timeoutMs })).toThrow("timeoutMs");
    }
  });
});
