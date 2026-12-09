import "server-only";
import { hostedExamPreview } from "./hosted-config";

function isLoopback(hostname: string) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

export function isDisposableExamFixture(url: URL, env = process.env): boolean {
  if (process.env.UNITEST_EXAM_FIXTURE_BUILD !== "1" || env.VERCEL || env.VERCEL_ENV || env.K_SERVICE ||
      env.UNITEST_DISPOSABLE_WIRE !== "1" || env.UNITEST_EXAM_FIXTURE_START !== "1" ||
      env.UNITEST_LOCAL_EXAM_PUBLICATION !== "1" || env.DB_PROVIDER !== "postgres" || !isLoopback(url.hostname)) return false;
  try {
    const database = new URL(env.DATABASE_URL ?? "");
    return ["postgres:", "postgresql:"].includes(database.protocol) && database.hostname === "127.0.0.1" &&
      database.pathname === "/unitest_exam_wire" && database.username === "exam_runtime" &&
      Boolean(database.port) && database.port === env.UNITEST_WIRE_DATABASE_PORT;
  } catch {
    return false;
  }
}

export function localExamPublicationEnabled(url: string, env = process.env): boolean {
  if (env.VERCEL || env.VERCEL_ENV || env.K_SERVICE ||
      env.UNITEST_LOCAL_EXAM_PUBLICATION !== "1" || env.DB_PROVIDER !== "postgres") return false;
  try {
    const request = new URL(url);
    if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") return isDisposableExamFixture(request, env);
    const database = new URL(env.DATABASE_URL ?? "");
    return ["postgres:", "postgresql:"].includes(database.protocol) &&
      isLoopback(database.hostname) && isLoopback(request.hostname);
  } catch {
    return false;
  }
}

export function examPublicationEnabled(url: string, env = process.env): boolean {
  return hostedExamPreview(url, env) !== null || localExamPublicationEnabled(url, env);
}
