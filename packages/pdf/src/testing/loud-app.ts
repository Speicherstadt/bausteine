/*
 * An app that reads a document whose worker prints on both of its outputs before it answers. Prints "read"; whatever
 * else appears on the outputs of this app came through from the worker.
 */
import { fileURLToPath } from "node:url";
import { createPdfReader } from "../reader.ts";

const worker = fileURLToPath(new URL("./fake-worker.ts", import.meta.url));
const reader = createPdfReader({ workerCommand: [process.execPath, worker] });
const { pages } = await reader.info({ key: "loud", load: () => new Uint8Array([1]) });
console.log(pages > 0 ? "read" : "not read");
reader.close();
