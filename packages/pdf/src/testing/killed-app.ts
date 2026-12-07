/*
 * An app in the middle of a page that never finishes, to be killed from outside. Arguments: the file the worker writes
 * its process id into, and "at once" for an app that kills itself in the moment it has handed the page to the worker,
 * which is then still starting. Prints "ended" should the read ever end.
 */
import { fileURLToPath } from "node:url";
import { createPdfReader } from "../reader.ts";
import { endlessPdf } from "./pdf.ts";

const worker = fileURLToPath(new URL("./worker-with-pid.ts", import.meta.url));
const reader = createPdfReader({ workerCommand: [process.execPath, worker, process.argv[2] ?? ""] });
const load = () => {
  // With what `load` returns the reader starts the worker and sends the page, before anything else gets its turn
  if (process.argv[3] === "at once") setImmediate(() => process.kill(process.pid, "SIGKILL"));
  return endlessPdf();
};
await reader.pageImage({ key: "endless", load }, 1, 100).catch(() => {});
console.log("ended");
