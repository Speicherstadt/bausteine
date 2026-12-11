import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type Key, parseKey } from "./key.ts";

/*
 * A key kept in a file, for apps that run without configuration: made once on the first start, readable by the owner
 * only (mode 0600), and never overwritten. A copy of the database alone then reveals no secret.
 */

const OWNER_ONLY = 0o600;

const read = async (file: string): Promise<Key | undefined> => {
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch (error) {
    // Only a missing file leads to a new key; an unreadable one must not be replaced
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const parsed = parseKey(content.trim());
  if (!parsed.ok) throw new Error(`${file}: not a key (expected 32 bytes as base64); the file is left untouched`);
  // Windows has no such modes; there the folder's permissions decide
  if (process.platform !== "win32" && ((await stat(file)).mode & 0o077) !== 0) await chmod(file, OWNER_ONLY);
  return parsed.key;
};

/**
 * The key in `file`. A missing file is created with a random key; an existing one is read, tightened to mode 0600 if
 * others could read it, and refused if it does not hold a key.
 */
export const loadKeyFile = async (file: string): Promise<Key> => {
  const existing = await read(file);
  if (existing) return existing;
  await mkdir(dirname(file), { recursive: true });
  try {
    // "wx" fails if the file appeared meanwhile, so two starts at once cannot end up with two keys
    await writeFile(file, `${randomBytes(32).toString("base64")}\n`, { mode: OWNER_ONLY, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const key = await read(file);
  if (!key) throw new Error(`${file}: the key file disappeared while it was being created`);
  return key;
};
