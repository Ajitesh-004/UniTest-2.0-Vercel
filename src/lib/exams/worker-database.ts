import "server-only";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { isReleaseTestingExamDatabase } from "./hosted-config";

let workerDatabase: PostgresDatabaseAdapter | undefined;
let hostedWorkerDatabase: PostgresDatabaseAdapter | undefined;

export function getHostedExamWorkerDatabase(env = process.env) {
  const dsn = env.UNITEST_EXAM_WORKER_DATABASE_URL;
  if (!dsn || !isReleaseTestingExamDatabase(dsn, "worker")) return null;
  return hostedWorkerDatabase ??= new PostgresDatabaseAdapter(dsn, 2);
}

// The worker endpoint checks the hosted gate before reaching this function.
export function getLocalExamWorkerDatabase(env = process.env) {
  try {
    const worker = new URL(env.UNITEST_LOCAL_EXAM_WORKER_DATABASE_URL ?? "");
    const application = new URL(env.DATABASE_URL ?? "");
    if (!["postgres:", "postgresql:"].includes(worker.protocol) ||
      worker.host !== application.host || worker.pathname !== application.pathname ||
      worker.search || worker.hash || !worker.username || !worker.password ||
      decodeURIComponent(worker.username) === decodeURIComponent(application.username)) return null;
    return workerDatabase ??= new PostgresDatabaseAdapter(worker.toString(), 2);
  } catch {
    return null;
  }
}
