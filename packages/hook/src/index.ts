import { run } from "./run.js";

try {
  await run(process.argv.slice(2), process.stdin);
} catch {
  // never block a session
}
process.exit(0);
