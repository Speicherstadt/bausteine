import { expect, test, vi } from "vitest";
import { repoStats, shortCount } from "./repo-stats.ts";

const answer = (response: Response) => (async () => response) as unknown as typeof fetch;

test("kürzt große Zahlen wie GitHub", () => {
  expect([0, 44, 999, 1000, 1084, 12_345, 99_960].map(shortCount)).toEqual(["0", "44", "999", "1k", "1.1k", "12.3k", "100k"]);
});

test("liest Sterne und Forks", async () => {
  const request = answer(Response.json({ stargazers_count: 1084, forks_count: 146 }));
  expect(await repoStats("https://github.com/a/b", { request })).toEqual({
    stars: "1.1k",
    forks: "146",
  });
});

test("ohne Antwort von GitHub fehlen nur die Zahlen", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const request = answer(new Response("", { status: 403 }));
  expect(await repoStats("https://github.com/a/b", { request })).toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(await repoStats("https://example.org/a/b", { request })).toBeUndefined();
  warn.mockRestore();
});
