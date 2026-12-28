// Server start checks (Node runtime only; imported by instrumentation.ts).
import { keySetupProblem } from "./lib/key-crypto";

const problem = keySetupProblem();
if (problem?.level === "error") {
  console.error(`\n${problem.message}\n`);
  process.exit(1); // a production server without its own encryption key would put every saved API key at risk
} else if (problem) {
  console.warn(problem.message);
}
