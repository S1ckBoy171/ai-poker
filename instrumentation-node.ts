// Server start (Node runtime only; imported by instrumentation.ts): errors that escape every handler are reported
// instead of only reaching the console, and the start itself is logged.
import { info, report } from "./lib/monitor";

process.on("unhandledRejection", (reason) => {
  void report("unhandled promise rejection", reason);
});
process.on("uncaughtExceptionMonitor", (error) => {
  void report("uncaught exception", error); // Node still crashes afterwards, as it should
});

info("server started", { node: process.version, alerts: process.env.ALERT_WEBHOOK_URL ? "webhook" : "log only" });
