/*
 * An app that reads a document twice with a pause between and then has nothing left to do, without closing its reader.
 * Argument: the file the worker writes its process id into. Prints the number of pages after each read.
 */
import { fileURLToPath } from "node:url";
import { createPdfReader } from "../reader.ts";
import { textPdf } from "./pdf.ts";

const worker = fileURLToPath(new URL("./worker-with-pid.ts", import.meta.url));
const reader = createPdfReader({ workerCommand: [process.execPath, worker, process.argv[2] ?? ""] });
const source = { key: "a", load: () => textPdf([{ lines: ["a"] }]) };
console.log((await reader.info(source)).pages);
await new Promise((resolve) => setTimeout(resolve, 200));
// Nothing but this job keeps the app alive now
console.log((await reader.info(source)).pages);
