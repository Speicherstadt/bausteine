/**
 * Dateien aus docs/ unter derselben Adresse ausliefern (Option `files`), ohne Verweise in website/public/: beim Bauen
 * kopiert, in `astro dev` direkt geliefert. Nur was auf ein Muster passt und wirklich in docs/ liegt.
 */
import { constants, createReadStream } from "node:fs";
import { copyFile, mkdir, realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, sep } from "node:path";

/** Muster gelten ab docs/ und dürfen nicht hinausführen. */
export const assertPatterns = (patterns: readonly string[], option: string) => {
  const outside = patterns.find((pattern) => !pattern || pattern.startsWith("/") || pattern.includes("\\") || pattern.split("/").includes(".."));
  if (outside !== undefined) throw new Error(`${option}: „${outside}“ muss ein Muster innerhalb von docs/ sein, etwa assets/**`);
};

const visible = (segments: readonly string[]) => segments.every((segment) => segment && !segment.startsWith("."));

const matches = (path: string, patterns: readonly string[]) => patterns.some((pattern) => new Bun.Glob(pattern).match(path));

/** Die Datei hinter einem Pfad ab docs/, falls sie ausgeliefert werden darf */
const allowed = async (docs: string, path: string, patterns: readonly string[]) => {
  // Keine versteckten Dateien, damit auch kein „..“
  const plain = !/[\\\0]/.test(path) && visible(path.split("/"));
  if (!plain || !matches(path, patterns)) return undefined;
  try {
    const [root, file] = await Promise.all([realpath(docs), realpath(join(docs, path))]);
    // Ein Verweis in docs/ darf weder hinausführen noch auf Verstecktes zeigen
    return file.startsWith(root + sep) && visible(file.slice(root.length + 1).split(sep)) && (await stat(file)).isFile() ? file : undefined;
  } catch {
    return undefined;
  }
};

/** `path` wie in der Adresse, also noch kodiert, ohne / am Anfang */
export const findFile = async (docs: string, path: string, patterns: readonly string[]) => {
  try {
    return await allowed(docs, decodeURIComponent(path), patterns);
  } catch {
    return undefined;
  }
};

/** Kopiert nach dem Build; was dort schon liegt (Seiten, public/), bleibt. */
export const copyFiles = async (docs: string, dist: string, patterns: readonly string[]) => {
  const paths = await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: docs, onlyFiles: true }));
  await Promise.all(
    paths.map(async (path) => {
      const file = await allowed(docs, path, patterns);
      if (!file) return;
      await mkdir(dirname(join(dist, path)), { recursive: true });
      await copyFile(file, join(dist, path), constants.COPYFILE_EXCL).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
    }),
  );
};

/** Für den Entwicklungsserver von Vite */
export const serveFiles =
  (docs: string, base: string, patterns: readonly string[]) => async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const [url = ""] = (request.url ?? "").split("?");
    const path = url.startsWith(`${base}/`) ? url.slice(base.length + 1) : url.slice(1);
    const file = await findFile(docs, path, patterns);
    if (!file) return next();
    response.setHeader("content-type", Bun.file(file).type);
    createReadStream(file).pipe(response);
  };
