export type RepoStats = { stars: string; forks: string };

/** 1084 → 1.1k, wie auf GitHub */
export const shortCount = (count: number) => (count < 1000 ? String(count) : `${(count / 1000).toFixed(count < 99_950 ? 1 : 0).replace(/\.0$/, "")}k`);

/**
 * Sterne und Forks, beim Bauen geholt: Im Browser gefragt, sähe GitHub jeden Besucher. Ohne Antwort
 * fehlen nur die Zahlen, der Build läuft weiter.
 */
export const repoStats = async (href: string | undefined, { request = fetch, token = process.env.GITHUB_TOKEN } = {}): Promise<RepoStats | undefined> => {
  const repo = href && /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/?$/.exec(href)?.[1];
  if (!repo) return undefined;
  try {
    const response = await request(`https://api.github.com/repos/${repo}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { stargazers_count: stars, forks_count: forks } = await response.json();
    if (typeof stars !== "number" || typeof forks !== "number") throw new Error("keine Zahlen");
    return { stars: shortCount(stars), forks: shortCount(forks) };
  } catch (error) {
    console.warn(`Sterne und Forks von ${repo} fehlen: ${error}`);
    return undefined;
  }
};
