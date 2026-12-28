import type { Instrumentation } from "next";

// Runs once when the server starts, before it takes requests. Node-only checks live in instrumentation-node.ts.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}

/** Every error Next catches while serving a page or an API route: logged as one line, and alerted (lib/monitor.ts). */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  const { report } = await import("./lib/monitor");
  await report("request failed", error, {
    method: request.method,
    path: request.path.split("?")[0], // no query string: it could carry something private
    route: context.routePath,
    routeType: context.routeType,
  });
};
