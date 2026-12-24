/**
 * Health with the real state of the app: "live" says the process answers, "ready" runs the checks the app passes
 * (database, migrations, a service it depends on), each against a time limit, and says which one is red. A check
 * that hangs counts as red after its limit, so a monitor never waits on a dead database; its error message never
 * leaves the app, because it may hold a connection string.
 */

/** Passes when it returns anything but `false`; fails when it throws, rejects or returns `false`. */
export type HealthCheck = () => unknown;

export type CheckState = "ok" | "failed" | "timeout";

export type HealthReport = {
  status: "ok" | "unavailable";
  checks: Record<string, CheckState>;
};

export type HealthOptions = {
  /** Name shown in the answer → check; the name is the only thing about a check the answer shows */
  checks: Record<string, HealthCheck>;
  /** Per check, default 2000 ms; only limits a check that waits (a promise), a synchronous one blocks the process */
  timeoutMs?: number;
};

export type Health = {
  /** The checks' states without HTTP, for a command or a log */
  check: () => Promise<HealthReport>;
  /** 200 while the process answers; for the liveness probe */
  live: () => Response;
  /** 200 when every check passed, 503 otherwise, with each check's state */
  ready: () => Promise<Response>;
};

const DEFAULT_TIMEOUT_MS = 2000;
/** After this a run that still hangs is given up and the check is started anew (never before its own limit) */
const GIVE_UP_MS = 30_000;
const NO_STORE = { "cache-control": "no-store" };

export const createHealth = ({ checks, timeoutMs = DEFAULT_TIMEOUT_MS }: HealthOptions): Health => {
  if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) throw new Error("timeoutMs must be a positive number");
  // A check still running from an earlier request is waited on again instead of started once more: a monitor
  // polling every few seconds would otherwise pile up one hanging database ping per poll. But not forever: a promise
  // that never settles (a connection lost without an error) would keep "ready" red until the app restarts.
  const running = new Map<string, { run: Promise<CheckState>; since: number }>();
  const giveUpMs = Math.max(GIVE_UP_MS, timeoutMs);

  const start = (name: string, check: HealthCheck) => {
    const earlier = running.get(name);
    if (earlier && performance.now() - earlier.since < giveUpMs) return earlier.run;
    const run = (async (): Promise<CheckState> => ((await check()) === false ? "failed" : "ok"))()
      .catch((): CheckState => "failed")
      .finally(() => {
        // A given-up run that settles late must not remove the one that replaced it
        if (running.get(name)?.run === run) running.delete(name);
      });
    running.set(name, { run, since: performance.now() });
    return run;
  };

  const withinLimit = async (run: Promise<CheckState>): Promise<CheckState> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<CheckState>((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    try {
      return await Promise.race([run, late]);
    } finally {
      clearTimeout(timer);
    }
  };

  const check = async (): Promise<HealthReport> => {
    const entries = Object.entries(checks);
    const states = await Promise.all(entries.map(([name, run]) => withinLimit(start(name, run))));
    const result = Object.fromEntries(entries.map(([name], index) => [name, states[index] ?? "failed"]));
    return { status: states.every((state) => state === "ok") ? "ok" : "unavailable", checks: result };
  };

  return {
    check,
    live: () => Response.json({ status: "ok" }, { headers: NO_STORE }),
    ready: async () => {
      const report = await check();
      return Response.json(report, { status: report.status === "ok" ? 200 : 503, headers: NO_STORE });
    },
  };
};
