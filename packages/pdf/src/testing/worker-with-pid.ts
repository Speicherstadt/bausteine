/* worker.ts, after writing its process id into the file named as argument: a test finds the process again */
import { writeFileSync } from "node:fs";

writeFileSync(process.argv[2] ?? "", String(process.pid));
await import("../worker.ts");
