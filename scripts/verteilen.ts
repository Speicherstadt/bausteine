import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BRANCH,
  bunAddAufrufe,
  type GitHubRelease,
  neuesteReleases,
  paketJsonDurchsuchen,
  planen,
  prBeschreibung,
  prTitel,
  type Release,
  REPO,
} from "./verteilung.ts";

/*
 * Aktualisiert eingebundene Bausteine-Pakete per Pull Request in jedem Abnehmer-Repo aus abnehmer.json
 * (.github/workflows/release.yml). Analog zu werkbank/werkzeug/skills/verteilen.ts: je Repo ein Branch
 * `bausteine/aktualisieren`, den nur dieses Skript schreibt; ein offener Pull Request von dort wird aktualisiert.
 *
 * Secret SKILLS_TOKEN: Token mit Schreibrecht auf Inhalte und Pull Requests der Abnehmer-Repos.
 * GITHUB_TOKEN dient im --probe-Lauf als Fallback zum Lesen der Releases dieses Repos.
 *
 *   bun scripts/verteilen.ts            öffnet oder aktualisiert die Pull Requests
 *   bun scripts/verteilen.ts --probe    zeigt nur, was sich ändern würde
 */

const probe = process.argv.includes("--probe");
const schreibToken = process.env.SKILLS_TOKEN ?? "";
const leseToken = schreibToken || process.env.GITHUB_TOKEN || "";
const wurzel = new URL("..", import.meta.url).pathname;

function bereinigen(text: string): string {
  let ausgabe = text;
  for (const geheimnis of [schreibToken, leseToken]) {
    if (geheimnis) ausgabe = ausgabe.replaceAll(geheimnis, "***");
  }
  return ausgabe;
}

function kindUmgebung(): NodeJS.ProcessEnv {
  const { SKILLS_TOKEN: _s, GITHUB_TOKEN: _g, GH_TOKEN: _gh, ...rest } = process.env;
  return rest;
}

async function github<T>(pfad: string, token: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "bausteine-verteilen",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (init.body) headers["content-type"] = "application/json";
  const antwort = await fetch(`https://api.github.com${pfad}`, { ...init, headers });
  if (!antwort.ok) throw new Error(`GitHub ${init.method ?? "GET"} ${pfad}: ${antwort.status} ${await antwort.text()}`);
  return (await antwort.json()) as T;
}

async function releasesLaden(): Promise<Record<string, Release>> {
  const alle: GitHubRelease[] = [];
  for (let seite = 1; seite <= 10; seite++) {
    const teil = await github<GitHubRelease[]>(`/repos/${REPO}/releases?per_page=100&page=${seite}`, leseToken);
    alle.push(...teil);
    if (teil.length < 100) break;
  }
  return neuesteReleases(alle);
}

function paketDateienFinden(basis: string, unterpfad = ""): string[] {
  const ordner = unterpfad ? join(basis, unterpfad) : basis;
  const ergebnis: string[] = [];
  for (const eintrag of readdirSync(ordner, { withFileTypes: true })) {
    if (eintrag.name === "node_modules" || eintrag.name.startsWith(".")) continue;
    const rel = unterpfad ? `${unterpfad}/${eintrag.name}` : eintrag.name;
    if (eintrag.isDirectory()) ergebnis.push(...paketDateienFinden(basis, rel));
    else if (eintrag.isFile() && eintrag.name === "package.json") ergebnis.push(rel);
  }
  return ergebnis;
}

async function repoAktualisieren(repo: string, neueste: Record<string, Release>): Promise<void> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error(`Ungültiger Repo-Name: ${repo}`);
  const arbeit = mkdtempSync(join(tmpdir(), "bausteine-verteilen-"));
  try {
    // Schreib-Token für private Repos und Push; im Probe-Lauf ohne SKILLS_TOKEN öffentlich klonen
    // (ein Repo-gebundener GITHUB_TOKEN aus bausteine bekäme bei anderen Repos 403)
    const url = schreibToken ? `https://x-access-token:${schreibToken}@github.com/${repo}.git` : `https://github.com/${repo}.git`;
    const git = (...args: string[]) => execFileSync("git", args, { cwd: arbeit, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git("clone", "--depth", "1", "--quiet", url, ".");
    const basis = git("rev-parse", "--abbrev-ref", "HEAD").trim();

    const funde = paketDateienFinden(arbeit).flatMap((datei) => paketJsonDurchsuchen(datei, readFileSync(join(arbeit, datei), "utf8")));
    const plan = planen(funde, neueste);
    if (plan.length === 0) {
      console.log(`${repo}: aktuell`);
      return;
    }
    console.log(`${repo}: ${plan.map((a) => `${a.paket} ${a.alt} → ${a.neu}`).join(", ")}${probe ? " (Probe)" : ""}`);
    if (probe) return;

    const env = kindUmgebung();
    for (const aufruf of bunAddAufrufe(plan)) {
      const feldFlag = aufruf.feld === "devDependencies" ? ["-d"] : aufruf.feld === "optionalDependencies" ? ["--optional"] : [];
      execFileSync("bun", ["add", "--ignore-scripts", ...feldFlag, ...aufruf.urls], {
        cwd: join(arbeit, aufruf.verzeichnis),
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    }

    const geaendert = [...new Set([...plan.map((a) => a.datei), ...(existsSync(join(arbeit, "bun.lock")) ? ["bun.lock"] : [])])];
    git("add", "--", ...geaendert);
    if (git("status", "--porcelain").trim() === "") {
      console.log(`${repo}: unverändert`);
      return;
    }

    const titel = prTitel(plan);
    git("-c", "user.name=bausteine[bot]", "-c", "user.email=bausteine@users.noreply.github.com", "commit", "--quiet", "--signoff", "-m", titel);
    git("push", "--force", "--quiet", "origin", `HEAD:refs/heads/${BRANCH}`);

    const [owner] = repo.split("/");
    const offen = await github<{ number: number }[]>(`/repos/${repo}/pulls?state=open&head=${owner}:${BRANCH}`, schreibToken);
    const body = prBeschreibung(plan);
    if (offen.length > 0) {
      await github(`/repos/${repo}/pulls/${offen[0]!.number}`, schreibToken, { method: "PATCH", body: JSON.stringify({ title: titel, body }) });
      console.log(`${repo}: Pull Request #${offen[0]!.number} aktualisiert`);
    } else {
      const pr = await github<{ number: number }>(`/repos/${repo}/pulls`, schreibToken, {
        method: "POST",
        body: JSON.stringify({ title: titel, head: BRANCH, base: basis, body }),
      });
      console.log(`${repo}: Pull Request #${pr.number} geöffnet`);
    }
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

async function haupt(): Promise<void> {
  if (!schreibToken && !probe) {
    console.log("::notice title=Bausteine::SKILLS_TOKEN fehlt, nichts verteilt.");
    return;
  }
  const neueste = await releasesLaden();
  if (Object.keys(neueste).length === 0) {
    console.log("Keine Releases gefunden, nichts zu verteilen.");
    return;
  }
  const { repos } = JSON.parse(readFileSync(join(wurzel, "abnehmer.json"), "utf8")) as { repos: string[] };
  let fehler = false;
  for (const repo of repos) {
    try {
      await repoAktualisieren(repo, neueste);
    } catch (ursache) {
      const meldung = bereinigen(ursache instanceof Error ? ursache.message : String(ursache));
      if (probe && !schreibToken) {
        console.log(`::warning title=Bausteine::${repo} übersprungen (Probe ohne SKILLS_TOKEN): ${meldung}`);
      } else {
        console.error(`::error title=Bausteine::${repo}: ${meldung}`);
        fehler = true;
      }
    }
  }
  if (fehler) process.exitCode = 1;
}

await haupt();
