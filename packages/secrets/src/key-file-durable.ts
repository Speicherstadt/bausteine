import { constants, type FileHandle, open } from "node:fs/promises";
import { dirname, isAbsolute, sep } from "node:path";
import { named } from "./named.ts";

/**
 * Whether a failed fsync leaves nothing to do: EINVAL where the file system has no fsync, EBADF where a system flushes
 * only what is open for writing (a key file that is there is open for reading only). PostgreSQL leaves out both for
 * folders (fsync_fname_ext in src/backend/storage/file/fd.c).
 */
const withoutFsync = (error: unknown): boolean => {
  const { code } = error as NodeJS.ErrnoException;
  return code === "EINVAL" || code === "EBADF";
};

/** fsync on the open `path` (fsync(2), DESCRIPTION); any failure but withoutFsync fails the start, with the path named */
export const sync = async (path: string, handle: FileHandle): Promise<void> => {
  await handle.sync().catch((error: unknown) => {
    if (!withoutFsync(error)) throw named(path, error);
  });
};

/** The folder and every folder above it */
const upToTheTop = (folder: string): string[] => (dirname(folder) === folder ? [folder] : [folder, ...upToTheTop(dirname(folder))]);

/**
 * fsync on a folder, so that a new entry in it survives a crash (fsync(2), DESCRIPTION). Windows refuses it (EPERM), so
 * there it is left out. So is a folder the app may not read, which cannot be opened for it: a folder above the key file
 * need not be the app's. And so is one whose file system has no fsync for folders (withoutFsync). PostgreSQL leaves out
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
    await sync(folder, handle);
  } finally {
    await handle.close();
  }
};

/**
 * fsync on every folder from that of `file` up to the top, so that the entry of the file in its folder, and that of
 * each folder in the one above, survives a crash. One after the other, each with one file open: the folders need no
 * more files left to open than reading the key file does.
 */
export const syncFolders = async (file: string): Promise<void> => {
  // A relative path goes on from the working directory, put in front as text: a relative one would end there. Not
  // resolve, which takes ".." away by the text of the path, where the system goes up from the folder it has reached,
  // through a link too (path_resolution(7)).
  const absolute = isAbsolute(file) ? file : `${process.cwd()}${sep}${file}`;
  for (const folder of upToTheTop(dirname(absolute))) await syncFolder(folder);
};
