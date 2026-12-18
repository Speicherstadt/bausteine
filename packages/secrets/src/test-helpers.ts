import { createHmac } from "node:crypto";
import { type Key, keyFromBytes } from "./key.ts";
import { loadKeyFile as load } from "./key-file.ts";

/** Bytes 0x00 to 0x1f, the key of the vector made with the code of Speicherstadt/steuerzentrale */
export const KEY_BASE64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

export const testKey = (fill?: number): Key => {
  const bytes = fill === undefined ? Uint8Array.from({ length: 32 }, (_, i) => i) : new Uint8Array(32).fill(fill);
  const result = keyFromBytes(bytes);
  if (!result.ok) throw new Error("test key");
  return result.key;
};

/**
 * HKDF-SHA256 written out from RFC 5869 (section 2.2 extract, 2.3 expand) with HMAC only, so the tests do not check
 * the package against the same library call it makes. hkdf.test.ts checks this helper against the RFC's test vector.
 */
export const hkdfByHand = (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Buffer => {
  const prk = createHmac("sha256", salt.length > 0 ? salt : new Uint8Array(32))
    .update(ikm)
    .digest();
  const blocks: Buffer[] = [];
  let previous: Buffer = Buffer.alloc(0);
  for (let counter = 1; Buffer.concat(blocks).length < length; counter++) {
    previous = createHmac("sha256", prk)
      .update(previous)
      .update(info)
      .update(Buffer.from([counter]))
      .digest();
    blocks.push(previous);
  }
  return Buffer.concat(blocks).subarray(0, length);
};

/**
 * The pool Node cuts its small Buffers from (Buffer.from, Buffer.concat, Buffer.allocUnsafe): one ArrayBuffer of
 * Buffer.poolSize bytes that all of them share, so `.buffer` of any of them is the whole pool. Bun has no such pool,
 * every Buffer there has memory of its own: a test that looks for something in the pool shows nothing under Bun.
 */
export const sharedPool = (): ArrayBufferLike => Buffer.from("x").buffer;

/** A pool that holds nothing of what ran before: fills the current one until Node starts another. Under Bun there is none to fill. */
export const freshPool = (): ArrayBufferLike => {
  const used = sharedPool();
  while (sharedPool() === used) Buffer.allocUnsafe(1024);
  return sharedPool();
};

/** Whether one of the pools holds `needle`. A full pool is replaced by a new one, so a test looks at the one before and the one after. */
export const poolHolds = (pools: readonly ArrayBufferLike[], needle: Uint8Array): boolean => pools.some((pool) => Buffer.from(pool).includes(needle));

export const flipBit = (bytes: Uint8Array, index: number): Uint8Array => {
  const copy = Uint8Array.from(bytes);
  copy[index] = (copy[index] ?? 0) ^ 0x01;
  return copy;
};

/** nobody on Linux; any user who is not root and does not own the key file would do */
export const OTHER_USER = 65534;

/** Runs as another user of the machine, with the rights of root taken away for that time */
export const asUser = async <T>(uid: number | undefined, run: () => Promise<T>): Promise<T> => {
  if (uid === undefined) return run();
  process.setegid?.(uid);
  process.seteuid?.(uid);
  try {
    return await run();
  } finally {
    process.seteuid?.(0);
    process.setegid?.(0);
  }
};

/**
 * Why this process may not switch to the user and back, or undefined if it may. Being root is not enough: root without
 * CAP_SETUID and CAP_SETGID is refused (EPERM), and so is root in a user namespace that maps no other user (EINVAL).
 */
export const switchRefusal = (uid: number): string | undefined => {
  if (typeof process.seteuid !== "function" || typeof process.setegid !== "function") return "this runtime cannot switch users";
  try {
    process.setegid(uid);
    process.seteuid(uid);
    return process.geteuid?.() === uid ? undefined : "the switch did not take";
  } catch (error) {
    return `the switch was refused (${(error as NodeJS.ErrnoException).code})`;
  } finally {
    // Back to root, which needs no right; if even that fails, the tests after this one must not run as someone else
    process.seteuid(0);
    process.setegid(0);
  }
};

/** How the refusals over permissions and over the owner end: where chmod or chown is no way out, the key comes from somewhere else */
const ELSEWHERE = "keep the key file elsewhere, or provide the key as a secret mounted read-only or from the environment";
export const WHERE_THE_MODE_DOES_NOT_STAY = `Where the mode of a file does not stay as set (a file system without Unix permissions, a Kubernetes volume with fsGroup), ${ELSEWHERE}`;
export const WHERE_THE_OWNER_DOES_NOT_CHANGE = `Where the owner of a file cannot be changed (a file system that sets the owner itself, a user the container does not know), ${ELSEWHERE}`;

/** The refusal of a key file of the user `owner`, for an app that runs as `app`; "<file>" stands for the path */
export const refusedAsForeign = (owner: number, app: number): string =>
  `refused: <file>: the key file belongs to another user (uid ${owner}), who can replace the key in it. Make sure it still holds your key, give the file to the user of the app (chown ${app}; where a container maps users, to the user who is ${app} inside it) and start again. ${app === 0 ? "" : "A file of root is read as well, but only from a read-only mount. "}${WHERE_THE_OWNER_DOES_NOT_CHANGE}`;

/** The refusal of a key file that shows the uid the app runs as, `uid`, while the system does not take the app for its owner */
export const refusedAsNotOwn = (uid: number): string =>
  `refused: <file>: the key file belongs to another user, who can replace the key in it: it shows uid ${uid}, the uid of the app, which a user namespace shows for every user it does not map, and the system does not take the app for its owner (/proc/self/fd: EPERM). Make sure it still holds your key, then give the file to the user the app runs as on the host, or map the owner of the file into the namespace and run the app as that user, and start again. Otherwise ${ELSEWHERE}`;

/** The refusal of a key file that shows the uid the app runs as, `uid`, where the system gave no answer to whose it is; `why` is what it gave */
export const refusedAsUnanswered = (uid: number, why: string): string =>
  `refused: <file>: the key file shows uid ${uid}, the uid of the app, which a user namespace may show for every user it does not map, and the system could not be asked whether the file is the app's own (/proc/self/fd: ${why}). Mount /proc where it is missing, or provide the key as a secret mounted read-only or from the environment`;

/** The refusal of a key file that shows uid 0 where users a user namespace does not map may show uid 0 as well, for an app that runs as `app`, not as root */
export const refusedAsMaybeUnmappedRoot = (app: number): string =>
  `refused: <file>: the key file shows uid 0, which a user namespace may show for every user it does not map as well as for root (/proc/sys/kernel/overflowuid names 0, or nothing that can be read as a uid), and an app that is not root does not ask the system whether the file is root's. Give the file to the user of the app (chown ${app}) and start again, or provide the key from the environment`;

/** The refusal of a key file whose owner could not be told for want of files or memory: `where` failed with `code` */
export const refusedForWant = (where: string, code: string): string =>
  `refused: <file>: the app had no file left to open or no memory to spare (${where}: ${code}), so it could not tell whose the key file is. Start it again once it has`;

/** The starts of a test that have not come to an end */
const running = new Set<Promise<unknown>>();

/**
 * loadKeyFile, remembered until it ends. A test that runs out of time leaves its start behind, and a start that goes on
 * once the folder of the test is removed creates the folder and a key file in it anew: see startsEnded.
 */
export const loadKeyFile: typeof load = (file) => {
  const start = load(file);
  running.add(start);
  const ended = () => running.delete(start);
  start.then(ended, ended);
  return start;
};

/** Waits for every start of the test to end, before the test removes its folder */
export const startsEnded = async (): Promise<void> => {
  await Promise.allSettled([...running]);
};
