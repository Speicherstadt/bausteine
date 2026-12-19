import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, type Stats } from "node:fs";
import { constants, type FileHandle, mkdir, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Key, parseKey } from "./key.ts";

/*
 * A key kept in a file, for apps that run without configuration: made once on the first start, readable by the owner
 * only (mode 0600; access control lists, on macOS and Windows, are the operator's), and never overwritten. A copy of
 * the database alone then reveals no secret.
 *
 * The file holds one key per line and nothing else: the first line is the current key, the lines below are old keys
 * that still open what they wrote. The operator rotates by putting a new key on top.
 */

/** `keys[0]` is the current key, as in every ring; a key file always holds at least one */
type KeyRing = readonly [Key, ...Key[]];

const OWNER_ONLY = 0o600;
const GROUP_OR_OTHERS_WRITE = 0o022;
/** Any right of the group or of others */
const GROUP_OR_OTHERS = 0o077;
/** For the folders made here: whoever may write to the folder can delete or replace the key file, whatever its mode */
const FOLDER_OWNER_ONLY = 0o700;
/** How long a start waits for another start that has created the file and not yet written the key into it */
const WRITE_WAIT_MS = 1000;
const WRITE_POLL_MS = 10;
/** More than a key file holds: a key is a line of 45 bytes, so 64 KiB take a ring of over a thousand keys */
const SIZE_LIMIT = 64 * 1024;
/** How the refusals over permissions and over the owner end: where chmod or chown is no way out, the key comes from somewhere else */
const ELSEWHERE = "keep the key file elsewhere, or provide the key as a secret mounted read-only or from the environment";
const WHERE_THE_MODE_DOES_NOT_STAY = `Where the mode of a file does not stay as set (a file system without Unix permissions, a Kubernetes volume with fsGroup), ${ELSEWHERE}`;
const WHERE_THE_OWNER_DOES_NOT_CHANGE = `Where the owner of a file cannot be changed (a file system that sets the owner itself, a user the container does not know), ${ELSEWHERE}`;

/** The keys of the lines. One line that is no key refuses the whole file: skipped, it would be an old key gone missing. */
const keysOf = (file: string, content: string): KeyRing => {
  const found: { key: Key; line: number }[] = [];
  for (const [index, line] of content.split("\n").entries()) {
    const text = line.trim();
    if (text === "") continue;
    const parsed = parseKey(text);
    // The messages name the line, never what it says: it may be a key with a typo
    if (!parsed.ok) throw new Error(`${file}: line ${index + 1} is not a key (expected 32 bytes as base64 or base64url); the file is left untouched`);
    // A key that stands twice is a slip of the operator, most likely the old key put on top again instead of a new one.
    // Compared in place: a copy to look the key up by would lie in the pool of Node's small Buffers (key.ts).
    const first = found.find((earlier) => timingSafeEqual(earlier.key.bytes, parsed.key.bytes));
    if (first) throw new Error(`${file}: line ${index + 1} repeats the key of line ${first.line}; the file is left untouched`);
    found.push({ key: parsed.key, line: index + 1 });
  }
  const [current, ...old] = found.map((one) => one.key);
  if (!current) throw new Error(`${file}: not a key (expected 32 bytes as base64 or base64url); the file is left untouched`);
  return [current, ...old];
};

/** The system's error for an open file does not say which file it is, so the path is put in front; `wayOut` is what the error leaves to say */
const named = (file: string, error: unknown, wayOut = ""): Error => {
  const { code, message } = error as NodeJS.ErrnoException;
  return Object.assign(new Error(`${file}: ${message}${wayOut}`, { cause: error }), { code });
};

/** The file opened for reading, or undefined if there is no file */
const opened = async (file: string): Promise<FileHandle | undefined> => {
  try {
    // Without O_NONBLOCK, opening a FIFO waits until somebody opens it for writing: the start would hang on whoever
    // put one there. A regular file is read the same with or without it. Windows has no such flag (undefined).
    return await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    // Only a missing file leads to a new key; an unreadable one must not be replaced
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

/** The uid a user namespace shows for every user it does not map, unless the host has set another (/proc/sys/kernel/overflowuid) */
const UNMAPPED_UID = 65534;

/** The errors of a system that has no file left to open (EMFILE, ENFILE) or no memory to spare (ENOMEM) at the moment */
const SHORT_OF = new Set(["EMFILE", "ENFILE", "ENOMEM"]);

/**
 * The refusal where the owner of the file could not be told for want of files or memory: `where` failed with `error`.
 * What decides without an answer cannot be read then either, so the start fails, and says why rather than that /proc
 * is missing. Not taken as a yes: another user can use up the files of the whole system (ENFILE).
 */
const forWant = (file: string, where: string, error: unknown): Error => {
  const { code } = error as NodeJS.ErrnoException;
  return Object.assign(
    new Error(
      `${file}: the app had no file left to open or no memory to spare (${where}: ${code}), so it could not tell whose the key file is. Start it again once it has`,
      { cause: error },
    ),
    { code },
  );
};

/**
 * Whether `uid` may be the one a user namespace shows for every user it does not map: 65534, or what the host has set
 * in its place. Where that cannot be read although it is there (masked, as containers mask paths in /proc), any uid
 * may be. Where it is not there at all, as without /proc, only 65534 counts: another choice of the host stays unknown,
 * and taking every uid for it would refuse every app without /proc. Without a file or memory to read it, the start
 * fails for that reason (forWant).
 */
const mayBeUnmapped = (file: string, uid: number): boolean => {
  if (uid === UNMAPPED_UID) return true;
  const overflow = "/proc/sys/kernel/overflowuid";
  try {
    const set = readFileSync(overflow, "utf8").trim();
    return !/^\d+$/.test(set) || Number(set) === uid;
  } catch (error) {
    const { code = "" } = error as NodeJS.ErrnoException;
    if (SHORT_OF.has(code)) throw forWant(file, overflow, error);
    return code !== "ENOENT";
  }
};

/** What the system says when asked whether this process owns an open file: yes, no, or why there was no answer */
type Ownership = "own" | "foreign" | { unanswered: string; error?: unknown };

/**
 * Asks the system whether this process owns the open file `info` is of. Linux opens a file with O_NOATIME for its owner,
 * and for a process with CAP_FOWNER if its namespace maps the owner (open(2); EPERM otherwise), on a read-only file
 * system too, and it goes by the users as they are, not as a user namespace shows them. Asked through /proc/self/fd,
 * which leads to the open file itself, whatever the path names by now; what was opened is compared with the open file,
 * in case /proc is not what the system puts there. Any other failure says nothing about the owner: no /proc (ENOENT),
 * no file left to open (EMFILE).
 *
 * A yes is no proof for a process with CAP_FOWNER, which opens the file of every user its namespace maps the way the
 * owner does: an app that holds it and whose own user the namespace does not map takes the file of a user mapped to
 * the uid of the unmapped ones for its own. A no is one for root as well: CAP_FOWNER counts only for a file whose
 * owner the namespace maps (inode_owner_or_capable in fs/inode.c), so the file of an unmapped user is refused to root.
 */
const ownership = async (handle: FileHandle, info: Stats): Promise<Ownership> => {
  let again: FileHandle;
  try {
    again = await open(`/proc/self/fd/${handle.fd}`, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOATIME);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "EPERM" ? "foreign" : { unanswered: code ?? "unknown", error };
  }
  try {
    const { dev, ino } = await again.stat();
    return dev === info.dev && ino === info.ino ? "own" : { unanswered: "it leads to another file" };
  } finally {
    await again.close();
  }
};

/**
 * Refuses the open file unless it is the app's own, for a file that shows the uid the app runs as, `user`. The uid
 * alone does not say so: a user namespace shows every user it does not map as one uid, and an app that appears as
 * that uid sees their files as its own. So the system is asked. Its no refuses the file. Without an answer the uid
 * decides, as it does where there is nobody to ask: the file is refused only if the uid may be that of unmapped users.
 * Without an answer for want of files or memory, the start fails (forWant).
 */
const ownOrRefused = async (file: string, handle: FileHandle, info: Stats, user: number): Promise<void> => {
  const answer = await ownership(handle, info);
  if (answer === "own") return;
  if (answer === "foreign") {
    // No chown to a uid and no word about a file of root: inside the namespace the uid names no one user, and a file
    // of the host's root shows it as well
    throw new Error(
      `${file}: the key file belongs to another user, who can replace the key in it: it shows uid ${user}, the uid of the app, which a user namespace shows for every user it does not map, and the system does not take the app for its owner (/proc/self/fd: EPERM). Make sure it still holds your key, then give the file to the user the app runs as on the host, or map the owner of the file into the namespace and run the app as that user, and start again. Otherwise ${ELSEWHERE}`,
    );
  }
  const { code } = (answer.error ?? {}) as NodeJS.ErrnoException;
  if (code !== undefined && SHORT_OF.has(code)) throw forWant(file, "/proc/self/fd", answer.error);
  if (!mayBeUnmapped(file, user)) return;
  throw Object.assign(
    new Error(
      `${file}: the key file shows uid ${user}, the uid of the app, which a user namespace may show for every user it does not map, and the system could not be asked whether the file is the app's own (/proc/self/fd: ${answer.unanswered}). Mount /proc where it is missing, or provide the key as a secret mounted read-only or from the environment`,
      { cause: answer.error },
    ),
    { code },
  );
};

/**
 * The open file as `info` shows it, refused if it belongs to another user than the app's or root, or if its group or
 * others may write to it: whoever owns the file or may write to it may have put a key of their own into it. A file of
 * root is taken because root can rewrite every file anyway, whoever owns it, and because a mounted secret is root's,
 * as in Kubernetes; but not where uid 0 may be that of unmapped users, unless the app is root and the system says the
 * file is its own. An app that runs as root gets no exception: its file has to be root's. Closing the file would hide
 * that others could write to it and keeps nobody out who has opened it before; where the app sees the file read-only,
 * it cannot close it at all, while others may write to it through a writable mount of the volume. On macOS an access
 * control list can give rights the mode does not show; Node does not read it, so keeping it off is the operator's. The
 * messages name the file, never what it says. Returns the mode and the owner the file was taken with.
 */
const judged = async (file: string, handle: FileHandle, info: Stats): Promise<Pick<Stats, "mode" | "uid">> => {
  // Windows has no such owners and no such modes: the checks are skipped there, and access to the file and to its
  // folder is restricted with Windows ACLs, each on its own (the folder's do not decide for the file). Mode 0 leaves
  // nothing to take away afterwards.
  if (process.platform === "win32") return { mode: 0, uid: info.uid };
  // The user the system judges this process by when it opens a file
  const user = process.geteuid?.();
  if (info.uid !== 0 && info.uid !== user) {
    // chown root is no advice for an app that is not root: it cannot close a file of root, nor open one that is closed
    const roots = user === 0 ? "" : "A file of root is read as well, but only from a read-only mount. ";
    throw new Error(
      `${file}: the key file belongs to another user (uid ${info.uid}), who can replace the key in it. Make sure it still holds your key, give the file to the user of the app (chown ${user}; where a container maps users, to the user who is ${user} inside it) and start again. ${roots}${WHERE_THE_OWNER_DOES_NOT_CHANGE}`,
    );
  }
  if (process.platform === "linux" && user !== undefined) {
    // For root as for any other app: uid 0 is that of unmapped users too where the host has set it so
    if (info.uid === user) await ownOrRefused(file, handle, info, user);
    // An app that is not root does not ask about a file of root: without CAP_FOWNER the system says no either way
    // (EPERM), so the uid has to decide
    else if (mayBeUnmapped(file, 0)) {
      throw new Error(
        `${file}: the key file shows uid 0, which a user namespace may show for every user it does not map as well as for root (/proc/sys/kernel/overflowuid names 0, or nothing that can be read as a uid), and an app that is not root does not ask the system whether the file is root's. Give the file to the user of the app (chown ${user}) and start again, or provide the key from the environment`,
      );
    }
  }
  if ((info.mode & GROUP_OR_OTHERS_WRITE) !== 0) {
    throw new Error(
      `${file}: the key file can be written by its group or by others, so the key in it may have been replaced. Make sure it still holds your key, then run chmod 600 on the file (on a read-only file system: where the file can be changed) and start again. ${WHERE_THE_MODE_DOES_NOT_STAY}`,
    );
  }
  return info;
};

/**
 * Takes from the group and from others what they may do with the open file (mode 0600), and looks whether it is gone:
 * where the mount gives every file one mode (ntfs-3g without `permissions`, exFAT, FAT, CIFS without Unix extensions),
 * chmod reports success and changes nothing, and the key would stay open without a word. Only a read-only file system
 * (EROFS), as with a mounted secret, is accepted: who may read the file is then the operator's choice. Any other
 * failure (EPERM, EACCES) stops the start instead of leaving the key open. `owner` is whom the file belongs to.
 */
const keepOthersOut = async (file: string, handle: FileHandle, owner: number): Promise<void> => {
  try {
    await handle.chmod(OWNER_ONLY);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EROFS") return;
    const user = process.geteuid?.();
    // Only its owner changes the mode of a file. The file of another owner that got this far is root's.
    const roots = code === "EPERM" && owner !== user;
    throw named(
      file,
      error,
      roots
        ? `. The key file belongs to root and is open to its group or to others, which only its owner can change: give the file to the user of the app (chown ${user}), or mount it read-only`
        : "",
    );
  }
  const left = (await handle.stat()).mode & 0o777;
  if ((left & GROUP_OR_OTHERS) !== 0) {
    const mode = left.toString(8).padStart(4, "0");
    throw new Error(`${file}: chmod 600 left the key file open to its group or to others (mode ${mode}). ${WHERE_THE_MODE_DOES_NOT_STAY}`);
  }
};

/**
 * What the open file holds, as text, read up to the limit and no further: a file of gigabytes would take the memory of
 * the app, and the size the system reports says nothing (0 for /proc/self/pagemap, which does not end). A read gives
 * what is there at the moment, so it is repeated until the file ends. The bytes lie in memory of their own, not in the
 * pool of Node's small Buffers (key.ts).
 */
const contentOf = async (file: string, handle: FileHandle): Promise<string> => {
  const bytes = new Uint8Array(SIZE_LIMIT + 1);
  let length = 0;
  while (length < bytes.length) {
    const { bytesRead } = await handle.read(bytes, length, bytes.length - length).catch((error: unknown) => {
      throw named(file, error);
    });
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  if (length > SIZE_LIMIT) throw new Error(`${file}: the key file is larger than 64 KiB, which no key file is; nothing of it was used`);
  return new TextDecoder().decode(bytes.subarray(0, length));
};

/**
 * One look at the file: its keys, "empty" while it holds none yet, or undefined if there is no file. The file is opened
 * by its path once, and its kind, its permissions, its content and the chmod all go through that one handle: the path
 * may name another file from one call to the next, an open file stays the file it is. The question about its owner
 * (ownership) opens that open file once more, through /proc/self/fd, not through the path. Its owner, its permissions
 * and its content do not stay what they were, so owner and permissions are read twice, before and after the content.
 */
const look = async (file: string): Promise<KeyRing | "empty" | undefined> => {
  const handle = await opened(file);
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    // A FIFO or a device gives whatever its other end says, and reading it may never end. Nothing is read from them.
    if (!info.isFile()) throw new Error(`${file}: the key file is not a regular file; nothing was read from it`);
    // Before anything is read: what another user owns or others may write is not taken in at all, and closing the file
    // in time for the second look below would hide that they could
    await judged(file, handle, info);
    const content = await contentOf(file, handle);
    // Again, as the file is now that it was read: it may have been given away or opened to others since the first
    // look. Before the content counts for anything and before the file is closed, which goes by these permissions,
    // not the earlier ones. The kind of an open file cannot change, so it is not looked at again.
    const { mode, uid } = await judged(file, handle, await handle.stat());
    if (content.trim() === "") return "empty";
    const keys = keysOf(file, content);
    if ((mode & GROUP_OR_OTHERS) !== 0) await keepOthersOut(file, handle, uid);
    return keys;
  } finally {
    await handle.close();
  }
};

const read = async (file: string): Promise<KeyRing | undefined> => {
  let found = await look(file);
  // Creating the file and writing the key into it are two steps (create): an empty file is most likely another
  // start between them and gets a moment to finish. Every look opens the file anew and judges it anew. The moment is
  // measured by the clock, not in looks: a look takes its time, more so under load.
  const until = performance.now() + WRITE_WAIT_MS;
  while (found === "empty" && performance.now() < until) {
    await sleep(WRITE_POLL_MS);
    found = await look(file);
  }
  // One that stays empty is refused like any other file without a key: of no content, keysOf makes that refusal
  return found === "empty" ? keysOf(file, "") : found;
};

/** The folder and every folder above it */
const upToTheTop = (folder: string): string[] => (dirname(folder) === folder ? [folder] : [folder, ...upToTheTop(dirname(folder))]);

/**
 * fsync on a folder, so that a new entry in it survives a crash (fsync(2), DESCRIPTION). Windows refuses it (EPERM), so
 * there it is left out. So is a folder the app may not read, which cannot be opened for it: a folder above the key file
 * need not be the app's. And so is one whose file system has no fsync for folders (EINVAL, EBADF). PostgreSQL leaves out
 * both as well (fsync_fname_ext in src/backend/storage/file/fd.c).
 */
const syncFolder = async (folder: string): Promise<void> => {
  if (process.platform === "win32") return;
  // O_DIRECTORY: something else put in the place of the folder is refused at once; a FIFO would keep the start waiting
  const handle = await open(folder, constants.O_RDONLY | constants.O_DIRECTORY).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "EACCES") return undefined;
    throw error;
  });
  if (!handle) return;
  try {
    await handle.sync();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EINVAL" && code !== "EBADF") throw named(folder, error);
  } finally {
    await handle.close();
  }
};

/**
 * Creates the key file with `line` in it, then makes it durable with fsync: the file, and every folder from its own up
 * to the top, not only those this start created. mkdir names a new folder only to the start that created it, and another
 * start may have created folders and stopped before the file. It happens once, at the first start.
 */
const create = async (file: string, line: Uint8Array): Promise<void> => {
  // "wx" fails if the file appeared meanwhile, so two starts at once cannot end up with two keys
  const handle = await open(file, "wx", OWNER_ONLY);
  try {
    await handle.writeFile(line);
    await handle.sync();
  } catch (error) {
    throw named(file, error);
  } finally {
    await handle.close();
  }
  // From the absolute path: a relative one ends at the working directory
  await Promise.all(upToTheTop(dirname(resolve(file))).map(syncFolder));
};

/**
 * The keys in `file`, the current one first. A missing file is created with one random key, missing folders with mode
 * 0700, and made durable before the start goes on; an existing file is read, and refused if it is not a regular file,
 * if it belongs to another user than the app's or root, if it shows a uid that may be that of users a user namespace
 * does not map and the system does not say it is the app's own (README, "Key file"), if its group or others may write
 * to it, if it is larger than 64 KiB, if a line of it is not a key or repeats one, or if it holds no key. Any other
 * right of its group or others is taken away (mode 0600), except on a read-only file system, where the file is left as
 * it is; where it cannot be taken away, the file is refused. Without a file left to open or memory to spare for the
 * checks, the start fails.
 */
export const loadKeyFile = async (file: string): Promise<KeyRing> => {
  const existing = await read(file);
  if (existing) return existing;
  // The mode goes to every folder that is made here; one that is already there keeps its own
  await mkdir(dirname(file), { recursive: true, mode: FOLDER_OWNER_ONLY });
  try {
    // As bytes of their own: of a text, writeFile makes a Buffer from the pool of Node's small Buffers (key.ts)
    await create(file, new TextEncoder().encode(`${randomBytes(32).toString("base64")}\n`));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const keys = await read(file);
  // To the system the file was there when it was to be created and missing when it was to be opened
  if (!keys) {
    throw new Error(
      `${file}: the key file cannot be opened although it is there or was just created: a link that leads nowhere, or a file that disappeared while it was being created`,
    );
  }
  return keys;
};
