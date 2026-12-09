import "server-only";

const previewHost = "unitest-20-git-release-20-rc1-ajiteshkumara.vercel.app";
const databaseHost = "ep-empty-cloud-biuomdjj-pooler.c-5.ap-southeast-1.aws.neon.tech";

export function isReleaseTestingExamDatabase(raw: string | undefined, role: "application" | "worker") {
  try {
    const db = new URL(raw ?? "");
    const expectedRole = role === "application" ? "unitest_release_runtime" : "unitest_release_exam_worker";
    return ["postgres:", "postgresql:"].includes(db.protocol) && db.hostname === databaseHost &&
      (!db.port || db.port === "5432") && db.pathname === "/unitest" && db.username === expectedRole &&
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

export function hostedExamPreview(url: string, env = process.env) {
  if (env.VERCEL !== "1" || env.VERCEL_ENV !== "preview" || env.K_SERVICE ||
      env.VERCEL_GIT_COMMIT_REF !== "release/2.0-rc1" || env.VERCEL_BRANCH_URL !== previewHost ||
      !env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_PROJECT_PRODUCTION_URL.toLowerCase() === previewHost ||
      env.APP_BASE_URL !== `https://${previewHost}` || env.DB_PROVIDER !== "postgres" || env.AUTH_PROVIDER !== "server" ||
      env.UNITEST_HOSTED_EXAMS_ENABLED !== "1" || !isReleaseTestingExamDatabase(env.PREVIEW_DATABASE_URL, "application") ||
      !isReleaseTestingExamDatabase(env.UNITEST_EXAM_WORKER_DATABASE_URL, "worker")) return null;
  try {
    if (new URL(url).origin !== env.APP_BASE_URL) return null;
  } catch {
    return null;
  }
  const cap = env.UNITEST_HOSTED_EXAMS_MAX_ACTIVE ?? "10";
  if (!/^(?:[1-9]|10)$/.test(cap)) return null;
  return { admissionOpen: env.UNITEST_HOSTED_EXAMS_ADMISSION_OPEN === "1", maxActive: Number(cap) };
}

export function isObjectiveExamPaper(questions: readonly { type: string }[]) {
  return questions.length > 0 && questions.every(({ type }) => type === "mcq" || type === "true_false");
}
