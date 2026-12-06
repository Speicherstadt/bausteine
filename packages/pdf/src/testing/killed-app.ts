/*
 * An app in the middle of a page that never finishes, to be killed from outside. Argument: the file the worker writes
 * its process id into. Prints "ended" should the read ever end.
 */
import { fileURLToPath } from "node:url";
import { createPdfReader } from "../reader.ts";
import { endlessPdf } from "./pdf.ts";

const worker = fileURLToPath(new URL("./worker-with-pid.ts", import.meta.url));
const reader = createPdfReader({ workerCommand: [process.execPath, worker, process.argv[2] ?? ""] });
await reader.pageImage({ key: "endless", load: endlessPdf }, 1, 100).catch(() => {});
console.log("ended");
