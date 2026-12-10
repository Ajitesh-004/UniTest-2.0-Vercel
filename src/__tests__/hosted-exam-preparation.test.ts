import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { getDatabaseAdapter } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { hostedExamConfig, isHostedExamDatabase } from "@/lib/exams/hosted-config";
import { allowedGeminiKey, hasDirectGeminiIdentifier, requireEligibleGeminiActor } from "@/lib/gemini/access";
import { launchPolicyVersion } from "@/lib/launch-policy";
import { examPublicationEnabled } from "@/lib/exams/publication-gate";
import { hostedWrittenGradingEnabled, runHostedExamTick, verifyHostedExamWorkerTarget } from "@/lib/exams/hosted-coordinator";
import { enforceDistributedRateLimit } from "@/lib/security";
import { POST as tick } from "@/app/api/exams/coordinator/tick/route";
import { POST as localWorker } from "@/app/api/exams/internal/[action]/route";
import { POST as operator } from "@/app/api/exams/operator/retry-grading/route";

vi.mock("@/lib/auth/service", async original => ({ ...await original<typeof import("@/lib/auth/service")>(), requireVerifiedUser: vi.fn() }));
vi.mock("@/lib/db/adapter", async original => ({ ...await original<typeof import("@/lib/db/adapter")>(), getDatabaseAdapter: vi.fn() }));
vi.mock("@/lib/security", async original => ({ ...await original<typeof import("@/lib/security")>(), enforceDistributedRateLimit: vi.fn() }));
vi.mock("@/lib/exams/hosted-coordinator", async original => ({
  ...await original<typeof import("@/lib/exams/hosted-coordinator")>(),
  verifyHostedExamWorkerTarget: vi.fn().mockResolvedValue(true), runHostedExamTick: vi.fn(),
}));
vi.mock("@/lib/exams/worker-database", async original => ({
  ...await original<typeof import("@/lib/exams/worker-database")>(), getHostedExamWorkerDatabase: () => ({}),
}));

const branch = "unitest-20-git-release-20-rc1-ajiteshkumara.vercel.app";
const origin = `https://${branch}`;
const pooler = "ep-empty-cloud-biuomdjj-pooler.c-5.ap-southeast-1.aws.neon.tech";
const dsn = `postgresql://unitest_release_runtime:fixture-placeholder@${pooler}/unitest?sslmode=require`;
const preview = {
  NODE_ENV: "production",
  VERCEL: "1", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "release/2.0-rc1",
  VERCEL_BRANCH_URL: branch, VERCEL_PROJECT_PRODUCTION_URL: "production.example.test",
  APP_BASE_URL: origin, DB_PROVIDER: "postgres", AUTH_PROVIDER: "server",
  UNITEST_HOSTED_EXAMS_ENABLED: "1",
  PREVIEW_DATABASE_URL: dsn, UNITEST_EXAM_WORKER_DATABASE_URL: dsn.replace("unitest_release_runtime", "unitest_release_exam_worker"),
} satisfies NodeJS.ProcessEnv;
const productionOrigin = "https://unitest-ai.vercel.app";
const production = {
  ...preview,
  VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main", VERCEL_BRANCH_URL: undefined,
  VERCEL_PROJECT_ID: "prj_rveJhC9O7VnzLPNDCYBsmMfMfxNQ", VERCEL_PROJECT_PRODUCTION_URL: "unitest-ai.vercel.app",
  APP_BASE_URL: productionOrigin, UNITEST_PRODUCTION_EXAMS_ALLOWED: "1",
  DATABASE_URL: dsn.replace(pooler, "ep-soft-rice-bicqzcm3-pooler.c-5.ap-southeast-1.aws.neon.tech")
    .replace("unitest_release_runtime", "unitest_production_runtime"),
  UNITEST_EXAM_WORKER_DATABASE_URL: dsn.replace(pooler, "ep-soft-rice-bicqzcm3-pooler.c-5.ap-southeast-1.aws.neon.tech")
    .replace("unitest_release_runtime", "unitest_production_exam_worker"),
} satisfies NodeJS.ProcessEnv;

const id = "11111111-1111-4111-8111-111111111111";
const actor = vi.mocked(requireVerifiedUser);
const rate = vi.mocked(enforceDistributedRateLimit);
const processWork = vi.mocked(runHostedExamTick);
const stubEnvironment = (env: NodeJS.ProcessEnv = preview) => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
};
const request = (body: object, source = origin, target = origin) => new Request(target + "/api/exams/coordinator/tick", {
  method: "POST", headers: { "Origin": source, "Content-Type": "application/json" }, body: JSON.stringify(body),
});
function signIn(role: "teacher" | "student", owns: boolean) {
  actor.mockResolvedValue({ uid: "fixture-user", role } as Awaited<ReturnType<typeof requireVerifiedUser>>);
  rate.mockResolvedValue({ allowed: true, remaining: 3, retryAfterSeconds: 0 });
  const query = vi.fn().mockResolvedValue({ rows: [{ allowed: owns }] });
  const adapter = Object.create(PostgresDatabaseAdapter.prototype);
  adapter.withExamStudentTransaction = (operation: (tx: { query: typeof query }) => unknown) => operation({ query });
  vi.mocked(getDatabaseAdapter).mockReturnValue(adapter);
  return query;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("hosted examination gates", () => {
  it("allows Gemini on bound Production while keeping written exam AI off", () => {
    const env = { ...production, GEMINI_API_KEY: "fixture-only-placeholder", UNITEST_HOSTED_EXAM_AI_GRADING: "1" };
    expect(allowedGeminiKey(env)).toBe(env.GEMINI_API_KEY);
    expect(allowedGeminiKey({ ...env, UNITEST_PUBLIC_ACCESS: "1" })).toBe(env.GEMINI_API_KEY);
    expect(allowedGeminiKey({ ...env, VERCEL_PROJECT_ID: "prj_other" })).toBeUndefined();
    expect(allowedGeminiKey({ ...env, VERCEL_GIT_COMMIT_REF: "other" })).toBeUndefined();
    expect(allowedGeminiKey({ ...env, APP_BASE_URL: origin })).toBeUndefined();
    expect(hostedWrittenGradingEnabled(env)).toBe(false);
  });

  it("requires verified adult eligibility from the canonical origin in India without an account allowlist", () => {
    const env = { ...production, UNITEST_PUBLIC_ACCESS: "1", GEMINI_API_KEY: "fixture-only-placeholder" };
    const user = { uid: "fixture-user", emailVerified: true, launchEligibility: { adultConfirmed: true, policyVersion: launchPolicyVersion } } as Awaited<ReturnType<typeof requireVerifiedUser>>;
    const from = (country: string, target = productionOrigin) => new Request(target, { headers: { "x-vercel-ip-country": country } });
    expect(() => requireEligibleGeminiActor(from("IN"), user, env)).not.toThrow();
    expect(() => requireEligibleGeminiActor(from("IN"), { ...user, uid: "fixture-other" }, env)).not.toThrow();
    expect(() => requireEligibleGeminiActor(from("FR"), user, env)).toThrow();
    expect(() => requireEligibleGeminiActor(new Request(productionOrigin), user, env)).toThrow();
    expect(() => requireEligibleGeminiActor(from("IN", origin), user, env)).toThrow();
    expect(() => requireEligibleGeminiActor(from("IN"), { ...user, emailVerified: false }, env)).toThrow();
    expect(() => requireEligibleGeminiActor(from("IN"), { ...user, launchEligibility: undefined }, env)).toThrow();
    expect(hasDirectGeminiIdentifier("Use example@example.invalid or https://docs.google.com/document/fixture")).toBe(true);
    expect(hasDirectGeminiIdentifier("Explain BFS and DFS for Grade 5.")).toBe(false);
  });
  it("opens only the bound Preview and defaults admissions closed with a cap of ten", () => {
    expect(hostedExamConfig(origin, preview)).toEqual({ environment: "preview", admissionOpen: false, maxActive: 10 });
    expect(hostedExamConfig(origin, { ...preview, UNITEST_HOSTED_EXAMS_ADMISSION_OPEN: "1" }))
      .toEqual({ environment: "preview", admissionOpen: true, maxActive: 10 });
    expect(examPublicationEnabled("https://unique-preview.example.test", preview)).toBe(false);
    expect(examPublicationEnabled(origin.replace("https:", "http:"), preview)).toBe(false);
  });

  it.each([
    { UNITEST_HOSTED_EXAMS_ENABLED: undefined },
    { UNITEST_HOSTED_EXAMS_MAX_ACTIVE: "0" },
    { UNITEST_HOSTED_EXAMS_MAX_ACTIVE: "11" },
    { VERCEL_ENV: "production" },
    { VERCEL_GIT_COMMIT_REF: "main" },
    { VERCEL_BRANCH_URL: undefined },
    { VERCEL_PROJECT_PRODUCTION_URL: branch },
    { AUTH_PROVIDER: "firebase" },
    { K_SERVICE: "another-host" },
    { PREVIEW_DATABASE_URL: undefined },
    { UNITEST_EXAM_WORKER_DATABASE_URL: undefined },
    { UNITEST_EXAM_WORKER_DATABASE_URL: dsn },
    { PREVIEW_DATABASE_URL: dsn.replace(pooler, "wrong.neon.tech") },
    { PREVIEW_DATABASE_URL: dsn.replace("/unitest?", "/another?") },
    { PREVIEW_DATABASE_URL: dsn.replace("sslmode=require", "sslmode=disable") },
    { PREVIEW_DATABASE_URL: dsn + "&options=-csearch_path%3Dtest" },
  ])("rejects invalid or missing binding %j", overrides => {
    expect(examPublicationEnabled(origin, { ...preview, ...overrides })).toBe(false);
  });

  it("requires explicit Production activation and admits at most one attempt", () => {
    expect(hostedExamConfig(productionOrigin, production))
      .toEqual({ environment: "production", admissionOpen: false, maxActive: 1 });
    expect(hostedExamConfig(productionOrigin, {
      ...production, UNITEST_HOSTED_EXAMS_ADMISSION_OPEN: "1", UNITEST_HOSTED_EXAMS_MAX_ACTIVE: "1",
    })).toEqual({ environment: "production", admissionOpen: true, maxActive: 1 });
    expect(examPublicationEnabled("https://another-project.vercel.app", production)).toBe(false);
    expect(examPublicationEnabled(origin, production)).toBe(false);
    const newHost = "unitest-example.vercel.app";
    const newOrigin = `https://${newHost}`;
    expect(examPublicationEnabled(newOrigin, { ...production, APP_BASE_URL: newOrigin })).toBe(false);
    expect(examPublicationEnabled(newOrigin, {
      ...production, APP_BASE_URL: newOrigin, VERCEL_PROJECT_PRODUCTION_URL: newHost,
    })).toBe(false);
  });

  it("accepts Vercel's shorter system alias only with the exact canonical Production request and setting", () => {
    const legacyHost = "unitest-20.vercel.app";
    const legacyOrigin = `https://${legacyHost}`;
    const bound = { ...production, VERCEL_PROJECT_PRODUCTION_URL: legacyHost };
    expect(hostedExamConfig(`${productionOrigin}/api/exams/student/assignments`, bound))
      .toEqual({ environment: "production", admissionOpen: false, maxActive: 1 });
    expect(hostedExamConfig(legacyOrigin, bound)).toBeNull();
    expect(hostedExamConfig(legacyOrigin, { ...bound, APP_BASE_URL: legacyOrigin })).toBeNull();
    expect(hostedExamConfig(productionOrigin, { ...bound, VERCEL_PROJECT_ID: "prj_other" })).toBeNull();
  });

  it.each([
    { UNITEST_PRODUCTION_EXAMS_ALLOWED: undefined },
    { UNITEST_HOSTED_EXAMS_ENABLED: "0" },
    { UNITEST_HOSTED_EXAMS_MAX_ACTIVE: "2" },
    { VERCEL_PROJECT_ID: "prj_other" },
    { VERCEL_GIT_COMMIT_REF: "release/2.0-rc1" },
    { VERCEL_PROJECT_PRODUCTION_URL: branch },
    { VERCEL_PROJECT_PRODUCTION_URL: "unitest.in" },
    { APP_BASE_URL: origin },
    { DATABASE_URL: undefined },
    { DATABASE_URL: dsn.replace("unitest_release_runtime", "unitest_production_runtime") },
    { DATABASE_URL: production.DATABASE_URL.replace("ep-soft-rice-bicqzcm3", "ep-development-example") },
    { DATABASE_URL: production.DATABASE_URL.replace("c-5.ap-southeast", "c-6.ap-southeast") },
    { UNITEST_EXAM_WORKER_DATABASE_URL: production.DATABASE_URL },
    { UNITEST_EXAM_WORKER_DATABASE_URL: production.UNITEST_EXAM_WORKER_DATABASE_URL.replace(/[?].*$/, "?sslmode=disable") },
  ])("rejects invalid or missing Production configuration %j", overrides => {
    expect(examPublicationEnabled(productionOrigin, { ...production, ...overrides })).toBe(false);
  });

  it("keeps runtime identities distinct and legacy worker and operator routes local", async () => {
    expect(isHostedExamDatabase(preview.UNITEST_EXAM_WORKER_DATABASE_URL, "preview", "worker")).toBe(true);
    expect(isHostedExamDatabase(preview.UNITEST_EXAM_WORKER_DATABASE_URL, "preview", "application")).toBe(false);
    expect(isHostedExamDatabase(dsn, "preview", "worker")).toBe(false);
    stubEnvironment();
    const response = await localWorker(new Request(origin + "/api/exams/internal/reconcile", { method: "POST" }),
      { params: Promise.resolve({ action: "reconcile" }) });
    expect(response.status).toBe(404);
    expect((await operator(new Request(origin + "/api/exams/operator/retry-grading", { method: "POST" }))).status).toBe(404);
  });
});

describe("on-demand examination processing", () => {
  it("checks the Preview gate, same-origin and verified user before doing work", async () => {
    expect((await tick(request({ assignmentId: id }))).status).toBe(404);
    stubEnvironment();
    expect((await tick(request({ assignmentId: id }, "https://wrong.example.test"))).status).toBe(403);
    expect(actor).not.toHaveBeenCalled();
    actor.mockRejectedValueOnce(new AuthError("Synthetic unauthorized"));
    expect((await tick(request({ assignmentId: id }))).status).toBe(401);
    expect(processWork).not.toHaveBeenCalled();
  });

  it("denies mismatched roles and non-owned IDs, and rate-limits before processing", async () => {
    stubEnvironment();
    signIn("teacher", false);
    expect((await tick(request({ attemptId: id }))).status).toBe(404);
    expect((await tick(request({ assignmentId: id }))).status).toBe(404);
    rate.mockResolvedValueOnce({ allowed: false, remaining: 0, retryAfterSeconds: 12 });
    const response = await tick(request({ assignmentId: id }));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("12");
    expect(processWork).not.toHaveBeenCalled();
  });

  it.each([["teacher", "assignmentId"], ["student", "attemptId"]] as const)(
    "awaits authorized %s processing and returns no grades or counts", async (role, field) => {
      stubEnvironment();
      const query = signIn(role, true);
      const scope = { [field]: id };
      const entered = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      processWork.mockImplementationOnce(async () => { entered.resolve(); await finish.promise; });
      let sent = false;
      const response = tick(request(scope)).then(value => { sent = true; return value; });
      await entered.promise;
      expect(sent).toBe(false);
      finish.resolve();
      const result = await response;
      expect(result.status).toBe(200);
      expect(result.headers.get("Cache-Control")).toContain("no-store");
      expect(await result.json()).toEqual({ ok: true });
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining(role === "teacher" ? "teacher_id = $2" : "student_id = $2 AND state = 'finalized'"),
        [id, "fixture-user"],
      );
      expect(processWork).toHaveBeenCalledWith(expect.anything(), scope, false);
    },
  );

  it("checks the Production worker identity and denies processing on a mismatch", async () => {
    stubEnvironment(production);
    signIn("teacher", true);
    vi.mocked(verifyHostedExamWorkerTarget).mockResolvedValueOnce(false);
    expect((await tick(request({ assignmentId: id }, productionOrigin, productionOrigin))).status).toBe(503);
    expect(verifyHostedExamWorkerTarget).toHaveBeenCalledWith(expect.anything(), "production");
    expect(processWork).not.toHaveBeenCalled();
  });

  it("requires separate written-grading opt-in and a configured Gemini key", () => {
    expect(hostedWrittenGradingEnabled(preview)).toBe(false);
    expect(hostedWrittenGradingEnabled({ ...preview, UNITEST_HOSTED_EXAM_AI_GRADING: "1" })).toBe(false);
    expect(hostedWrittenGradingEnabled({ ...preview, UNITEST_HOSTED_EXAM_AI_GRADING: "1", GEMINI_API_KEY: "fixture-only-placeholder" })).toBe(true);
  });
});
