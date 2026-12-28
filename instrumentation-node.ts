// Server start (Node runtime only; imported by instrumentation.ts): the key check, error reporting, then the daily
// clean-up. Errors that escape every handler are reported instead of only reaching the console, and the start itself
// is logged.
import { scheduleCleanup } from "./lib/cleanup";
import { keySetupProblem } from "./lib/key-crypto";
import { info, report } from "./lib/monitor";

const problem = keySetupProblem();
if (problem?.level === "error") {
  console.error(`\n${problem.message}\n`);
  process.exit(1); // a production server without its own encryption key would put every saved API key at risk
} else if (problem) {
  console.warn(problem.message);
}

process.on("unhandledRejection", (reason) => {
  void report("unhandled promise rejection", reason);
});
process.on("uncaughtExceptionMonitor", (error) => {
  void report("uncaught exception", error); // Node still crashes afterwards, as it should
});

info("server started", { node: process.version, alerts: process.env.ALERT_WEBHOOK_URL ? "webhook" : "log only" });

scheduleCleanup(); // lib/cleanup.ts
