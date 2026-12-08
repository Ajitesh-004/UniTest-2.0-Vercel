// Loaded only by the disposable integration runner.
import { neonConfig } from "@neondatabase/serverless";
import { createRequire } from "node:module";

const bridge = Number(process.env.UNITEST_WIRE_BRIDGE_PORT);
const databasePort = Number(process.env.UNITEST_WIRE_DATABASE_PORT);
if (process.env.UNITEST_DISPOSABLE_WIRE !== "1" || ![bridge, databasePort].every(port =>
  Number.isInteger(port) && port > 1024 && port <= 65535)) {
  throw new Error("Disposable PostgreSQL bridge is not configured.");
}
for (const config of new Set([neonConfig, createRequire(import.meta.url)("@neondatabase/serverless").neonConfig])) {
  config.wsProxy = (host, port) => {
    if (host !== "127.0.0.1" || Number(port) !== databasePort) throw new Error("Fixture proxy rejected the database destination.");
    return `127.0.0.1:${bridge}/unitest-disposable`;
  };
  // The production adapter enforces secure WebSockets. The fixture tunnel is loopback on both ends.
  const descriptor = Object.getOwnPropertyDescriptor(config, "useSecureWebSocket");
  if (descriptor?.configurable) Object.defineProperty(config, "useSecureWebSocket", { get: () => false, set() {} });
  config.pipelineConnect = false;
  config.coalesceWrites = process.env.UNITEST_BROWSER_FOCUS === "performance" && process.env.UNITEST_BENCH_LEGACY_TRANSPORT !== "1";
}
