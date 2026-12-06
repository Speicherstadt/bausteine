/*
 * Stands in for worker.ts in the tests of the limits of reader.ts. The key of the request picks the behaviour; every
 * other request is answered at once, with the process id as page count so a test sees which process answered.
 */
import type { WorkerRequest, WorkerResponse } from "../protocol.ts";

const MIB = 1024 * 1024;
const eaten: Buffer[] = [];

function answer(request: WorkerRequest): WorkerResponse {
  if (request.key === "lost") return { id: request.id, ok: false, code: "missing" };
  if (request.key === "strange") return { id: request.id, ok: false, code: "<b>from the document</b>" as "unreadable" };
  if (request.op !== "text") return { id: request.id, ok: true, result: { pages: process.pid, sizes: [] } };
  // The names of the environment as words: a test sees what the process inherited
  const words = Object.keys(process.env).map((text) => ({ text, x: 0, y: 0, width: 1, height: 1 }));
  return { id: request.id, ok: true, result: { width: 1, height: 1, lines: [{ rotation: 0, words }], truncated: false } };
}

process.on("message", (message) => {
  const request = message as WorkerRequest;
  if (request.key === "hang") {
    // Busy like a render loop: no timer and no message gets through
    for (;;) eaten.length = 0;
  }
  if (request.key === "hog") {
    setInterval(() => eaten.push(Buffer.alloc(32 * MIB, 1)), 5);
    return;
  }
  if (request.key === "exit") process.exit(3);
  // Takes memory and keeps it, like a document the worker holds open; the answer waits until the reader has looked
  if (request.key.startsWith("heavy")) {
    eaten.push(Buffer.alloc(150 * MIB, 1));
    setTimeout(() => process.send?.(answer(request)), 300);
    return;
  }
  // Grows and still answers: the reader finds the memory above the limit when the answer is there
  if (request.key === "bloat") eaten.push(Buffer.alloc(400 * MIB, 1));
  process.send?.(answer(request));
});
