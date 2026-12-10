import "server-only";

const previewHost = "unitest-20-git-release-20-rc1-ajiteshkumara.vercel.app";
const previewDatabaseHost = "ep-empty-cloud-biuomdjj-pooler.c-5.ap-southeast-1.aws.neon.tech";
const productionProject = "prj_rveJhC9O7VnzLPNDCYBsmMfMfxNQ";
const vercelHostname = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/;
const productionDatabaseHost = "ep-soft-rice-bicqzcm3-pooler.c-5.ap-southeast-1.aws.neon.tech";

export type HostedExamEnvironment = "preview" | "production";

const databaseRoles = {
  preview: { application: "unitest_release_runtime", worker: "unitest_release_exam_worker" },
  production: { application: "unitest_production_runtime", worker: "unitest_production_exam_worker" },
} as const;

export function hostedExamWorkerRole(environment: HostedExamEnvironment) {
  return databaseRoles[environment].worker;
}

export function isHostedExamDatabase(
  raw: string | undefined, environment: HostedExamEnvironment, role: "application" | "worker",
) {
  try {
    const db = new URL(raw ?? "");
    const expectedHost = environment === "preview" ? previewDatabaseHost : productionDatabaseHost;
    return ["postgres:", "postgresql:"].includes(db.protocol) && db.hostname === expectedHost &&
      (!db.port || db.port === "5432") && db.pathname === "/unitest" && db.username === databaseRoles[environment][role] &&
      Boolean(db.password) && !db.hash &&
      [...db.searchParams.keys()].every(key => key === "sslmode" || key === "channel_binding") &&
      db.searchParams.getAll("sslmode").length === 1 &&
      ["require", "verify-full"].includes(db.searchParams.get("sslmode") ?? "") &&
      db.searchParams.getAll("channel_binding").length <= 1 &&
      (!db.searchParams.has("channel_binding") || db.searchParams.get("channel_binding") === "require");
  } catch {
    return false;
  }
}

export function hostedExamConfig(
  url: string, env = process.env,
): { environment: HostedExamEnvironment; admissionOpen: boolean; maxActive: number } | null {
  const environment = env.VERCEL_ENV;
  if (environment === "production" && env.UNITEST_HOSTED_EXAMS_ADMISSION_OPEN !== "1" && URL.canParse(url)) {
    const request = new URL(url);
    if (request.pathname === "/api/exams/student/assignments") {
      console.info("unitest-production-gate", {
        platform: env.VERCEL === "1" && !env.K_SERVICE,
        providers: env.DB_PROVIDER === "postgres" && env.AUTH_PROVIDER === "server",
        master: env.UNITEST_HOSTED_EXAMS_ENABLED === "1",
        allowed: env.UNITEST_PRODUCTION_EXAMS_ALLOWED === "1",
        project: env.VERCEL_PROJECT_ID === productionProject,
        branch: env.VERCEL_GIT_COMMIT_REF === "main",
        selectedHost: env.VERCEL_PROJECT_PRODUCTION_URL?.toLowerCase() === "unitest-20.vercel.app" ? "short-alias" :
          env.VERCEL_PROJECT_PRODUCTION_URL?.toLowerCase() === "unitest-ai.vercel.app" ? "canonical" : "other",
        canonical: env.APP_BASE_URL === "https://unitest-ai.vercel.app",
        requestOrigin: request.origin === "https://unitest-ai.vercel.app",
        application: isHostedExamDatabase(env.DATABASE_URL, "production", "application"),
        worker: isHostedExamDatabase(env.UNITEST_EXAM_WORKER_DATABASE_URL, "production", "worker"),
        cap: (env.UNITEST_HOSTED_EXAMS_MAX_ACTIVE ?? "1") === "1",
        writtenOff: env.UNITEST_HOSTED_EXAM_AI_GRADING !== "1",
      });
    }
  }
  if (env.VERCEL !== "1" || env.K_SERVICE || (environment !== "preview" && environment !== "production") ||
      env.DB_PROVIDER !== "postgres" || env.AUTH_PROVIDER !== "server" || env.UNITEST_HOSTED_EXAMS_ENABLED !== "1") return null;

  const productionUrl = env.VERCEL_PROJECT_PRODUCTION_URL?.toLowerCase();
  let host = previewHost;
  if (environment === "preview") {
    if (env.VERCEL_GIT_COMMIT_REF !== "release/2.0-rc1" || env.VERCEL_BRANCH_URL !== previewHost ||
        !productionUrl || productionUrl === previewHost) return null;
  } else {
    if (env.VERCEL_GIT_COMMIT_REF !== "main" || env.VERCEL_PROJECT_ID !== productionProject ||
        !productionUrl || !vercelHostname.test(productionUrl) || productionUrl === previewHost ||
        env.UNITEST_PRODUCTION_EXAMS_ALLOWED !== "1") return null;
    host = productionUrl;
  }

  const canonical = `https://${host}`;
  const applicationDsn = environment === "preview" ? env.PREVIEW_DATABASE_URL : env.DATABASE_URL;
  if (env.APP_BASE_URL !== canonical || !isHostedExamDatabase(applicationDsn, environment, "application") ||
      !isHostedExamDatabase(env.UNITEST_EXAM_WORKER_DATABASE_URL, environment, "worker")) return null;
  try {
    if (new URL(url).origin !== canonical) return null;
  } catch {
    return null;
  }
  const cap = env.UNITEST_HOSTED_EXAMS_MAX_ACTIVE ?? (environment === "production" ? "1" : "10");
  if (environment === "production" ? cap !== "1" : !/^(?:[1-9]|10)$/.test(cap)) return null;
  return { environment, admissionOpen: env.UNITEST_HOSTED_EXAMS_ADMISSION_OPEN === "1", maxActive: Number(cap) };
}

export function isObjectiveExamPaper(questions: readonly { type: string }[]) {
  return questions.length > 0 && questions.every(({ type }) => type === "mcq" || type === "true_false");
}
