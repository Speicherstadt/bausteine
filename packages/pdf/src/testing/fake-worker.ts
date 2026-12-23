/*
 * Stands in for worker.ts in the tests of the limits of reader.ts. The key of the request picks the behaviour; every
 * other request is answered at once, with the process id as page count so a test sees which process answered.
 */
import type { WorkerRequest, WorkerResponse } from "../protocol.ts";

const MIB = 1024 * 1024;
const eaten: Buffer[] = [];
/** Requests so far, this one included */
let served = 0;

function answer(request: WorkerRequest): WorkerResponse {
  // Like a worker that a document before has broken: refuses with the code in the key, unless the request is its first
  if (request.key.startsWith("refused:") && served > 1) return { id: request.id, ok: false, code: request.key.slice("refused:".length) as "unreadable" };
  if (request.key === "lost") return { id: request.id, ok: false, code: "missing" };
  if (request.key === "strange") return { id: request.id, ok: false, code: "<b>from the document</b>" as "unreadable" };
  // An image of a type the protocol does not have, as only a worker that was taken over would name it
  if (request.key === "html") {
    const bytes = Buffer.from("<script>alert(1)</script>").toString("base64");
    return { id: request.id, ok: true, result: { bytes, type: "text/html" as "image/png", width: 1, height: 1 } };
  }
  if (request.key === "jpeg") {
    return { id: request.id, ok: true, result: { bytes: "/9j/2Q==", type: "image/jpeg", width: 1, height: 1 } };
  }
  // Whether the document came with the request
  if (request.key.startsWith("sent?")) return { id: request.id, ok: true, result: { pages: request.pdf === undefined ? 0 : 1, sizes: [] } };
  if (request.op !== "text") return { id: request.id, ok: true, result: { pages: process.pid, sizes: [] } };
  // The names of the environment as words: a test sees what the process inherited
  const words = Object.keys(process.env).map((text) => ({ text, x: 0, y: 0, width: 1, height: 1 }));
  return { id: request.id, ok: true, result: { width: 1, height: 1, lines: [{ rotation: 0, words }], truncated: false } };
}

process.on("message", (message) => {
  const request = message as WorkerRequest;
  served++;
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
  // Prints as MuPDF warns about a broken file, quoting from it
  if (request.key === "loud") {
    process.stdout.write("geheim-4711 on stdout\n");
    process.stderr.write("geheim-4711 on stderr\n");
  }
  // Grows and still answers: the reader finds the memory above the limit when the answer is there
  if (request.key === "bloat") eaten.push(Buffer.alloc(400 * MIB, 1));
  process.send?.(answer(request));
});
