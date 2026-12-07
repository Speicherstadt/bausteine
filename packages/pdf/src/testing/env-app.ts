/*
 * An app that prints the names in its own environment and in that of its worker, as JSON. Started in a directory with
 * an .env file, it shows what of that file reaches the worker.
 */
import { fileURLToPath } from "node:url";
import { createPdfReader } from "../reader.ts";

const worker = fileURLToPath(new URL("./fake-worker.ts", import.meta.url));
const reader = createPdfReader({ workerCommand: [process.execPath, worker] });
// The fake worker gives the names of its environment as the words of the page
const page = await reader.pageText({ key: "env", load: () => new Uint8Array([1]) }, 1);
console.log(JSON.stringify({ app: Object.keys(process.env), worker: page.lines[0]?.words.map((word) => word.text) ?? [] }));
reader.close();
