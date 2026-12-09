import "server-only";
import { requireVerifiedTeacher } from "@/lib/auth/service";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { hostedExamPreview, isReleaseTestingExamDatabase } from "./hosted-config";
import { verifyHostedExamWorkerTarget } from "./hosted-coordinator";
import { getHostedExamWorkerDatabase } from "./worker-database";

const canonical = "https://unitest-20-git-release-20-rc1-ajiteshkumara.vercel.app";
const branch = "release/2.0-rc1";

function flag(value: string | undefined) {
  if (value === "1") return "on";
  if (value === "0") return "off";
  return value === undefined ? "missing" : "invalid";
}

export async function logHostedExamDiagnostics(request: Request, env = process.env) {
  if (env.VERCEL_ENV !== "preview" ||
      (env.VERCEL_GIT_COMMIT_REF !== branch && env.APP_BASE_URL !== canonical)) return;
  try {
    await requireVerifiedTeacher();
  } catch {
    return;
  }

  const origin = new URL(request.url).origin;
  const expectedHost = new URL(canonical).host;
  const checks = {
    vercel: env.VERCEL === "1",
    preview: env.VERCEL_ENV === "preview",
    cloudRunAbsent: !env.K_SERVICE,
    branch: env.VERCEL_GIT_COMMIT_REF === branch,
    branchUrlPresent: Boolean(env.VERCEL_BRANCH_URL),
    branchUrl: env.VERCEL_BRANCH_URL === expectedHost,
    productionUrlPresent: Boolean(env.VERCEL_PROJECT_PRODUCTION_URL),
    productionUrlDistinct: Boolean(env.VERCEL_PROJECT_PRODUCTION_URL) &&
      env.VERCEL_PROJECT_PRODUCTION_URL?.toLowerCase() !== expectedHost,
    appOrigin: env.APP_BASE_URL === canonical,
    requestOrigin: origin === canonical,
    requestUsesDeploymentHost: Boolean(env.VERCEL_URL) && new URL(request.url).host === env.VERCEL_URL,
    requestUsesHttp: new URL(request.url).protocol === "http:",
    postgres: env.DB_PROVIDER === "postgres",
    serverAuth: env.AUTH_PROVIDER === "server",
    master: flag(env.UNITEST_HOSTED_EXAMS_ENABLED),
    admission: flag(env.UNITEST_HOSTED_EXAMS_ADMISSION_OPEN),
    writtenGrading: flag(env.UNITEST_HOSTED_EXAM_AI_GRADING),
    cap: /^(?:[1-9]|10)$/.test(env.UNITEST_HOSTED_EXAMS_MAX_ACTIVE ?? "10"),
    applicationDsnPresent: Boolean(env.PREVIEW_DATABASE_URL),
    applicationDsn: isReleaseTestingExamDatabase(env.PREVIEW_DATABASE_URL, "application"),
    workerDsnPresent: Boolean(env.UNITEST_EXAM_WORKER_DATABASE_URL),
    workerDsn: isReleaseTestingExamDatabase(env.UNITEST_EXAM_WORKER_DATABASE_URL, "worker"),
    gate: hostedExamPreview(request.url, env) !== null,
  };
  let applicationIdentity = "skipped";
  let workerIdentity = "skipped";
  if (checks.vercel && checks.branch && checks.appOrigin) {
    if (checks.applicationDsn) {
      const db = new PostgresDatabaseAdapter(env.PREVIEW_DATABASE_URL, 1);
      try {
        const ready = await db.withExamStudentTransaction(async tx => {
          const { rows: [result] } = await tx.query<{ ready: boolean }>(
            `SELECT current_database() = 'unitest' AND current_user = 'unitest_release_runtime'
               AND NOT pg_has_role(current_user, 'unitest_owner', 'MEMBER') AS ready`,
          );
          return result?.ready === true;
        });
        applicationIdentity = ready ? "verified" : "mismatch";
      } catch {
        applicationIdentity = "unavailable";
      } finally {
        await db.close();
      }
    }
    if (checks.workerDsn) {
      try {
        const db = getHostedExamWorkerDatabase(env);
        workerIdentity = db && await verifyHostedExamWorkerTarget(db) ? "verified" : "mismatch";
      } catch {
        workerIdentity = "unavailable";
      }
    }
  }
  console.info("unitest.exam.preview_diagnostics", { ...checks, applicationIdentity, workerIdentity });
}
