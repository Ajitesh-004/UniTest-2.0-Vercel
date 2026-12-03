import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EvaluationAlreadySavedError, DatabaseConfigError, getDatabaseAdapter, resetDatabaseAdapterCacheForTests } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import type { Assessment, AssessmentResult } from "@/lib/schemas";
import { enforceDistributedRateLimit } from "@/lib/security";

const db = vi.hoisted(() => ({
  poolOptions: vi.fn(),
  attachPool: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
  closeClient: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({ attachDatabasePool: db.attachPool }));
vi.mock("@neondatabase/serverless", () => ({
  neonConfig: {},
  Pool: class extends EventEmitter {
    constructor(options: object) {
      super();
      db.poolOptions(options);
    }
    connect = db.connect;
    async end() {}
  },
}));

const fixtureUrl = "postgresql://mock:fixture@pool.invalid/unitest_test?sslmode=require";
const empty = { rows: [], rowCount: 0 };
const schema = { rows: [{ version: "001_initial_schema", server_version: 170000 }] };

function normalQuery(sql: string) {
  return sql.includes("FROM schema_migrations") ? schema : empty;
}

beforeEach(() => {
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("DATABASE_URL", "");
  db.query.mockReset().mockImplementation(async (sql: string) => normalQuery(sql));
  db.connect.mockReset().mockImplementation(async () => Object.assign(new EventEmitter(), {
    query: db.query,
    release: db.release,
    end: db.closeClient,
  }));
  db.closeClient.mockReset().mockResolvedValue(undefined);
  db.poolOptions.mockClear();
  db.attachPool.mockClear();
  db.release.mockClear();
});

afterEach(() => {
  resetDatabaseAdapterCacheForTests();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Neon serverless database lifecycle (mock driver)", () => {
  it("shares a lazy pool and one read-only schema probe among concurrent callers", async () => {
    const adapter = new PostgresDatabaseAdapter(fixtureUrl);
    expect(db.poolOptions).not.toHaveBeenCalled();
    await Promise.all([adapter.getUserById("one"), adapter.getUserById("two"), adapter.ensureSchema()]);
    expect(db.poolOptions).toHaveBeenCalledExactlyOnceWith({
      connectionString: fixtureUrl, max: 4, idleTimeoutMillis: 5000, connectionTimeoutMillis: 4000,
    });
    expect(db.attachPool).toHaveBeenCalledOnce();
    expect(db.connect).toHaveBeenCalledTimes(3);
    expect(db.release.mock.calls).toEqual([[false], [false], [false]]);
    const queries = db.query.mock.calls.map(([sql]) => String(sql));
    expect(queries.filter((sql) => sql.includes("FROM schema_migrations"))).toHaveLength(1);
    expect(queries.some((sql) => /CREATE|ALTER|DROP/i.test(sql))).toBe(false);
    expect(queries.some((sql) => sql.includes("SET LOCAL transaction_timeout = 6500"))).toBe(true);
    expect(queries.some((sql) => sql.includes("SET LOCAL statement_timeout = 5000") && sql.includes("lock_timeout = 2000"))).toBe(true);
    await adapter.close();
  });

  it("reports a missing schema safely and checks again after a failure", async () => {
    db.query.mockImplementationOnce(async () => empty).mockImplementationOnce(async () => empty);
    const adapter = new PostgresDatabaseAdapter(fixtureUrl);
    await expect(adapter.ensureSchema()).rejects.toMatchObject({ statusCode: 503, message: expect.stringContaining("schema") });
    expect(db.query).toHaveBeenCalledWith("ROLLBACK");
    await expect(adapter.ensureSchema()).resolves.toBeUndefined();
    await adapter.close();
  });

  it("requires a separate database URL in Vercel previews", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("DB_PROVIDER", "postgres");
    vi.stubEnv("DATABASE_URL", "postgresql://fixture@production.invalid/prod");
    vi.stubEnv("PREVIEW_DATABASE_URL", "");
    expect(() => getDatabaseAdapter()).toThrow("PREVIEW_DATABASE_URL");
    expect(db.poolOptions).not.toHaveBeenCalled();
    vi.stubEnv("PREVIEW_DATABASE_URL", fixtureUrl);
    await getDatabaseAdapter().getUserById("fixture");
    expect(db.poolOptions).toHaveBeenCalledWith(expect.objectContaining({ connectionString: fixtureUrl }));
  });

  it("uses the same pool after an acquisition timeout and hides the driver message", async () => {
    db.connect.mockRejectedValueOnce(new Error("timeout: synthetic-sensitive-detail"));
    const adapter = new PostgresDatabaseAdapter(fixtureUrl);
    await expect(adapter.getUserById("fixture")).rejects.toMatchObject({
      statusCode: 503, message: "The database is temporarily unavailable. Please try again.",
    });
    await expect(adapter.getUserById("fixture")).resolves.toBeNull();
    expect(db.poolOptions).toHaveBeenCalledOnce();
    await adapter.close();
  });

  it("rolls back PostgreSQL statement timeout and safely reuses the pool", async () => {
    const adapter = new PostgresDatabaseAdapter(fixtureUrl);
    await adapter.ensureSchema();
    db.query.mockImplementationOnce(async () => empty)
      .mockRejectedValueOnce(Object.assign(new Error("fixture statement timeout"), { code: "57014" }));
    await expect(adapter.getUserById("fixture")).rejects.toBeInstanceOf(DatabaseConfigError);
    expect(db.query).toHaveBeenLastCalledWith("ROLLBACK");
    expect(db.release).toHaveBeenLastCalledWith(false);
    await expect(adapter.getUserById("fixture")).resolves.toBeNull();
    await adapter.close();
  });

  it("closes the transport on a wire stall and discards the client", async () => {
    vi.useFakeTimers();
    const adapter = new PostgresDatabaseAdapter(fixtureUrl);
    await adapter.ensureSchema();
    let rejectQuery: (error: Error) => void = () => {};
    db.query.mockImplementationOnce(async () => empty)
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectQuery = reject; }));
    db.closeClient.mockImplementationOnce(async () => rejectQuery(new Error("connection closed")));
    const outcome = expect(adapter.getUserById("fixture")).rejects.toBeInstanceOf(DatabaseConfigError);
    await vi.advanceTimersByTimeAsync(7000);
    await outcome;
    expect(db.closeClient).toHaveBeenCalledOnce();
    expect(db.release).toHaveBeenLastCalledWith(true);
    expect(db.query).not.toHaveBeenCalledWith("ROLLBACK");
    await adapter.close();
  });

  it("rolls back all evaluation changes if the last write fails and recognizes the stored result on retry", async () => {
    const adapter = new PostgresDatabaseAdapter(fixtureUrl);
    const assessment = { id: "assessment", mode: "student", createdAt: "2026-01-01T00:00:00.000Z" } as Assessment;
    const result = { id: "result", assessmentId: assessment.id } as AssessmentResult;
    const data = {
      ownerUserId: "user", assessment, result, masteryProfile: [],
      revisionPlan: {
        id: "plan", userId: "user", assessmentId: assessment.id, assessmentTitle: "Math", subject: "Math",
        overallDecision: "practice" as const, rationale: "Fixture", activities: [], createdAt: assessment.createdAt,
      },
    };
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes("INSERT INTO revision_plans")) throw new Error("synthetic delayed write");
      return normalQuery(sql);
    });
    await adapter.ensureSchema();
    db.query.mockClear();
    await expect(adapter.saveCompletedEvaluation(data)).rejects.toBeInstanceOf(DatabaseConfigError);
    const written = db.query.mock.calls.map(([sql]) => String(sql));
    expect(written).toEqual(expect.arrayContaining([
      expect.stringContaining("pg_advisory_xact_lock"),
      expect.stringContaining("INSERT INTO assessment_attempts"),
      expect.stringContaining("INSERT INTO assessment_results"),
      expect.stringContaining("INSERT INTO mastery_profiles"),
      "ROLLBACK",
    ]));
    expect(written).not.toContain("COMMIT");
    expect(db.release).toHaveBeenLastCalledWith(false);

    db.query.mockClear();
    db.query.mockImplementation(async (sql: string) =>
      sql.includes("FROM assessment_results") ? { rows: [{ data: result }] } : normalQuery(sql)
    );
    await expect(adapter.saveCompletedEvaluation(data)).rejects.toMatchObject({ result });
    expect(db.query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO assessment_results"))).toBe(false);
    await expect(adapter.saveCompletedEvaluation(data)).rejects.toBeInstanceOf(EvaluationAlreadySavedError);
    await adapter.close();
  });

  it("uses shared database buckets and fails closed when consumption fails", async () => {
    vi.stubEnv("DB_PROVIDER", "postgres");
    vi.stubEnv("DATABASE_URL", fixtureUrl);
    db.query.mockImplementation(async (sql: string) =>
      sql.includes("INSERT INTO rate_limit_counters") ? { rows: [{ hit_count: 3, retry_after: 9 }] } : normalQuery(sql)
    );
    await expect(enforceDistributedRateLimit("fixture", 2)).resolves.toEqual({
      allowed: false, remaining: 0, retryAfterSeconds: 9,
    });
    const statement = db.query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO rate_limit_counters"));
    expect(statement?.[0]).toContain("statement_timestamp()");
    expect(statement?.[0]).toContain("ON CONFLICT");
    db.query.mockRejectedValueOnce(new Error("synthetic outage"));
    await expect(enforceDistributedRateLimit("fixture", 2)).rejects.toMatchObject({ statusCode: 503 });
  });
});
