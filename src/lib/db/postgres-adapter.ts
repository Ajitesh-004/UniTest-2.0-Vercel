import "server-only";
import crypto from "node:crypto";
import { Pool, neonConfig, type Client, type PoolClient, type QueryResultRow } from "@neondatabase/serverless";
import { attachDatabasePool } from "@vercel/functions";
import ws from "ws";
import { DB_CONFIG } from "@/config";
import { AuthError } from "@/lib/auth/error";
import type {
  AssessmentAttemptRecord,
  ConsumeEmailVerificationResult,
  ConsumePasswordResetResult,
  DatabaseAdapter,
  FailedCredentialEmail,
  IssuePasswordResetResult,
  IssueResendVerificationResult,
  RateLimitConsumptionResult,
  StoredAuthCredential,
  StoredAuthSession,
  StoredRevisionPlan,
  WorkspaceDeletionSummary,
} from "@/lib/db/adapter";
import { credentialAfterFailedEmail, DatabaseConfigError, EvaluationAlreadySavedError } from "@/lib/db/adapter";
import { logger } from "@/lib/logger";
import type { ExamPublication } from "@/lib/exams/publication";
import { ExamPublicationError, listPublishedAssignments, publishAssignment, type ExamTransaction } from "@/lib/exams/publication-store";
import { ExamStudentError } from "@/lib/exams/student-store";
import type {
  Assessment,
  AssessmentLifecycleStatus,
  AssessmentResult,
  Classroom,
  ConceptMasteryRecord,
  Enrollment,
  TutorChatMessage,
  UserProfile,
} from "@/lib/schemas";

class DatabaseWebSocket extends ws {
  constructor(address: string) {
    // A stalled peer must not extend the request by the default close handshake timeout.
    const options = { closeTimeout: 500, rejectUnauthorized: true };
    super(address, options);
  }
}

// Keep Neon's certificate-verified WebSocket transport for pooled transactions.
neonConfig.webSocketConstructor = DatabaseWebSocket;
neonConfig.useSecureWebSocket = true;

const SCHEMA_VERSION = "001_initial_schema";
const CONNECT_TIMEOUT_MS = 4_000;
const STATEMENT_TIMEOUT_MS = 5_000;
const TRANSACTION_TIMEOUT_MS = 11_000;
const SINGLE_QUERY_TIMEOUT_MS = 7_000;
const LOCK_TIMEOUT_MS = 2_000;
const IDLE_TRANSACTION_TIMEOUT_MS = 5_000;
const DATABASE_UNAVAILABLE = "The database is temporarily unavailable. Please try again.";
const SCHEMA_UNAVAILABLE = "The database schema is missing or incompatible. Contact the application administrator.";

function isMissingSchema(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err &&
    (err.code === "42P01" || err.code === "42703" || err.code === "3F000");
}

function timingSafeHexEquals(hexA: string, hexB: string): boolean {
  if (hexA.length !== hexB.length) return false;
  return crypto.timingSafeEqual(Buffer.from(hexA, "utf8"), Buffer.from(hexB, "utf8"));
}

export class PostgresUniqueViolationError extends Error {
  public readonly constraint?: string;
  constructor(message: string, constraint?: string) {
    super(message);
    this.name = "PostgresUniqueViolationError";
    this.constraint = constraint;
  }
}

function isPgUniqueViolation(err: unknown): err is { code: string; constraint?: string } {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "23505"
  );
}

/**
 * Production NeonDB Serverless PostgreSQL Adapter (`DB_PROVIDER=postgres`).
 *
 * Architecture & Guarantees:
 * - Implements all 36 domain methods + atomic auth/token/lock/rate-limit/deletion primitives.
 * - Uses parameterized SQL queries exclusively (`$1`, `$2`, ...) — zero string interpolation.
 * - Uses interactive WebSocket `Pool` transactions (`BEGIN` ... `FOR UPDATE` ... `COMMIT`/`ROLLBACK`)
 *   whenever multi-table consistency or row-level concurrency serialization is required.
 * - Compatible with both long-running Cloud Run containers and Vercel Serverless Functions.
 */
export class PostgresDatabaseAdapter implements DatabaseAdapter {
  public readonly providerName = "postgres" as const;
  private pool: Pool | null = null;
  private schemaReadyPromise: Promise<void> | null = null;
  private supportsTransactionTimeout = false;
  private readonly connectionString: string;

  constructor(connectionString?: string, private readonly poolLimit?: number) {
    const resolved = connectionString?.trim() || DB_CONFIG.databaseUrl;
    if (!resolved) {
      const variable = process.env.VERCEL_ENV === "preview" ? "PREVIEW_DATABASE_URL" : "DATABASE_URL";
      throw new DatabaseConfigError(
        `${variable} is not configured for the PostgreSQL adapter.`
      );
    }
    this.connectionString = resolved;
  }

  private getPool(): Pool {
    if (!this.pool) {
      const onVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
      this.pool = new Pool({
        connectionString: this.connectionString,
        max: this.poolLimit ?? (onVercel ? 4 : 10),
        idleTimeoutMillis: onVercel ? 5_000 : 15_000,
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      });
      this.pool.on("error", () => {
        logger.error("db.postgres.pool_error", { status: "error" });
      });
      if (onVercel) attachDatabasePool(this.pool);
    }
    return this.pool;
  }

  public async ensureSchema(): Promise<void> {
    if (!this.schemaReadyPromise) {
      this.schemaReadyPromise = this.runTransaction(async (client) => {
        const result = await client.query<{ version: string; server_version: number }>(
          `SELECT version, current_setting('server_version_num')::int AS server_version
           FROM schema_migrations WHERE version = $1`,
          [SCHEMA_VERSION]
        );
        const schema = result.rows[0];
        if (!schema) throw new DatabaseConfigError(SCHEMA_UNAVAILABLE);
        this.supportsTransactionTimeout = schema.server_version >= 170000;
      }, SINGLE_QUERY_TIMEOUT_MS).catch((err) => {
        this.schemaReadyPromise = null;
        throw err;
      });
    }
    await this.schemaReadyPromise;
  }

  public async close(): Promise<void> {
    if (this.pool) {
      const active = this.pool;
      this.pool = null;
      this.schemaReadyPromise = null;
      this.supportsTransactionTimeout = false;
      await active.end().catch(() => {});
    }
  }

  private async withTransaction<T>(
    fn: (client: PoolClient) => Promise<T>
  ): Promise<T> {
    await this.ensureSchema();
    return this.runTransaction(fn, TRANSACTION_TIMEOUT_MS);
  }

  private async query<Row extends QueryResultRow>(sql: string, values?: unknown[]) {
    return this.runTransaction((client) => client.query<Row>(sql, values), SINGLE_QUERY_TIMEOUT_MS);
  }

  private async runTransaction<T>(
    fn: (client: PoolClient) => Promise<T>,
    timeoutMs: number
  ): Promise<T> {
    const pool = this.getPool();
    const entered = performance.now();
    let client: PoolClient & Pick<Client, "end">;
    try {
      client = await pool.connect() as typeof client;
    } catch {
      logger.warn("db.postgres.acquisition_failed", { durationMs: Math.round(performance.now() - entered) });
      throw new DatabaseConfigError(DATABASE_UNAVAILABLE);
    }
    const began = performance.now();

    // Closing a busy Neon client destroys the socket and settles its active query.
    // A lost COMMIT acknowledgment is ambiguous. The application never retries a write here.
    let discard = false;
    const onClientError = () => { discard = true; };
    client.on("error", onClientError);
    const timer = setTimeout(() => {
      discard = true;
      void client.end().catch(() => {});
    }, timeoutMs);
    try {
      // SET LOCAL settings follow the transaction on a Neon/PgBouncer pooled endpoint.
      await client.query(`BEGIN;
        SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS};
        SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS};
        SET LOCAL idle_in_transaction_session_timeout = ${IDLE_TRANSACTION_TIMEOUT_MS};
        ${this.supportsTransactionTimeout ? `SET LOCAL transaction_timeout = ${timeoutMs - 500};` : ""}`);
      const result = await fn(client);
      if (discard) throw new DatabaseConfigError(DATABASE_UNAVAILABLE);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      if (!discard) {
        try {
          await client.query("ROLLBACK");
        } catch {
          discard = true;
        }
      }
      if (err instanceof DatabaseConfigError || err instanceof EvaluationAlreadySavedError ||
          err instanceof ExamPublicationError || err instanceof ExamStudentError || err instanceof AuthError || isPgUniqueViolation(err)) {
        throw err;
      }
      if (isMissingSchema(err)) {
        this.schemaReadyPromise = null;
        throw new DatabaseConfigError(SCHEMA_UNAVAILABLE);
      }
      const code = typeof err === "object" && err !== null && "code" in err ? err.code : undefined;
      if (code === "55P03" || code === "57014" || code === "40P01") {
        logger.warn("db.postgres.transaction_limit", { metadata: { category: code } });
      }
      throw new DatabaseConfigError(DATABASE_UNAVAILABLE);
    } finally {
      clearTimeout(timer);
      client.removeListener("error", onClientError);
      client.release(discard);
      if (process.env.UNITEST_DISPOSABLE_WIRE === "1" && process.env.UNITEST_EXAM_BENCH_TRACE === "1" && Math.random() < 0.1) {
        logger.info("db.postgres.bench_transaction", { durationMs: Math.round(performance.now() - began),
          metadata: { acquireMs: Math.round(began - entered), total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } });
      }
    }
  }

  // ===========================================================================
  // 1. Users, Credentials & Sessions
  // ===========================================================================

  async getUserById(uid: string): Promise<UserProfile | null> {
    await this.ensureSchema();
    const res = await this.query<{ data: UserProfile }>(
      "SELECT data FROM users WHERE uid = $1 LIMIT 1",
      [uid]
    );
    return res.rows[0]?.data ?? null;
  }

  async getUserByEmail(email: string): Promise<UserProfile | null> {
    await this.ensureSchema();
    const norm = email.trim().toLowerCase();
    const res = await this.query<{ data: UserProfile }>(
      "SELECT data FROM users WHERE LOWER(email) = $1 LIMIT 1",
      [norm]
    );
    return res.rows[0]?.data ?? null;
  }

  async recordLaunchEligibility(uid: string, policyVersion: string): Promise<UserProfile | null> {
    await this.ensureSchema();
    const result = await this.query<{ data: UserProfile }>(
      `UPDATE users SET data = CASE WHEN data #>> '{launchEligibility,policyVersion}' = $2
           AND data #>> '{launchEligibility,adultConfirmed}' = 'true' THEN data
         ELSE data || jsonb_build_object('launchEligibility', jsonb_build_object(
           'adultConfirmed', true, 'policyVersion', $2::text, 'acceptedAt', $3::text), 'updatedAt', $3::text) END,
         updated_at = CASE WHEN data #>> '{launchEligibility,policyVersion}' = $2
           AND data #>> '{launchEligibility,adultConfirmed}' = 'true' THEN updated_at ELSE $3::timestamptz END
       WHERE uid = $1 AND email_verified RETURNING data`,
      [uid, policyVersion, new Date().toISOString()],
    );
    return result.rows[0]?.data ?? null;
  }

  async saveUser(user: UserProfile): Promise<void> {
    await this.ensureSchema();
    const normalizedEmail = user.email.trim().toLowerCase();
    const normalized: UserProfile = {
      ...user,
      email: normalizedEmail,
    };
    try {
      await this.query(
        `INSERT INTO users (
           uid, email, role, email_verified, teacher_verified, share_progress, data, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz, $9::timestamptz)
         ON CONFLICT (uid) DO UPDATE SET
           email = EXCLUDED.email,
           role = EXCLUDED.role,
           email_verified = EXCLUDED.email_verified,
           teacher_verified = EXCLUDED.teacher_verified,
           share_progress = EXCLUDED.share_progress,
           data = CASE WHEN users.data ? 'launchEligibility'
             THEN jsonb_set(EXCLUDED.data, '{launchEligibility}', users.data->'launchEligibility')
             ELSE EXCLUDED.data END,
           updated_at = EXCLUDED.updated_at`,
        [
          normalized.uid,
          normalizedEmail,
          normalized.role,
          Boolean(normalized.emailVerified),
          Boolean(normalized.teacherVerified),
          Boolean(normalized.shareProgressWithClassrooms),
          JSON.stringify(normalized),
          normalized.createdAt,
          normalized.updatedAt,
        ]
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new PostgresUniqueViolationError(
          "An account with this email address already exists.",
          err.constraint
        );
      }
      throw err;
    }
  }

  async getCredentialByEmail(email: string): Promise<StoredAuthCredential | null> {
    await this.ensureSchema();
    const norm = email.trim().toLowerCase();
    const res = await this.query<{ data: StoredAuthCredential }>(
      "SELECT data FROM auth_credentials WHERE LOWER(email_normalized) = $1 LIMIT 1",
      [norm]
    );
    return res.rows[0]?.data ?? null;
  }

  async getCredentialByUid(uid: string): Promise<StoredAuthCredential | null> {
    await this.ensureSchema();
    const res = await this.query<{ data: StoredAuthCredential }>(
      "SELECT data FROM auth_credentials WHERE uid = $1 LIMIT 1",
      [uid]
    );
    return res.rows[0]?.data ?? null;
  }

  async saveCredential(cred: StoredAuthCredential): Promise<void> {
    await this.ensureSchema();
    const normalized: StoredAuthCredential = {
      ...cred,
      emailNormalized: cred.emailNormalized.trim().toLowerCase(),
    };
    await this.query(
      `INSERT INTO auth_credentials (uid, email_normalized, password_hash, data, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)
       ON CONFLICT (uid) DO UPDATE SET
         email_normalized = EXCLUDED.email_normalized,
         password_hash = EXCLUDED.password_hash,
         data = EXCLUDED.data,
         updated_at = EXCLUDED.updated_at`,
      [
        normalized.uid,
        normalized.emailNormalized,
        normalized.passwordHash,
        JSON.stringify(normalized),
        normalized.updatedAt,
      ]
    );
  }

  async clearFailedCredentialEmail(failure: FailedCredentialEmail): Promise<void> {
    await this.withTransaction(async (tx) => {
      const { rows } = await tx.query<{ data: StoredAuthCredential }>(
        "SELECT data FROM auth_credentials WHERE uid = $1 FOR UPDATE",
        [failure.uid]
      );
      const credential = rows[0]?.data;
      const updated = credential && credentialAfterFailedEmail(credential, failure);
      if (updated) {
        await tx.query(
          "UPDATE auth_credentials SET data = $2::jsonb, updated_at = $3::timestamptz WHERE uid = $1",
          [failure.uid, JSON.stringify(updated), updated.updatedAt]
        );
      }
    });
  }

  async getSession(sid: string): Promise<StoredAuthSession | null> {
    await this.ensureSchema();
    const res = await this.query<{
      data: StoredAuthSession;
      revoked_at: Date | string | null;
    }>("SELECT data, revoked_at FROM auth_sessions WHERE sid = $1 LIMIT 1", [sid]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      ...row.data,
      revokedAt: row.revoked_at
        ? new Date(row.revoked_at).toISOString()
        : row.data.revokedAt ?? null,
    };
  }

  async getSessionWithUser(sid: string, uid: string) {
    await this.ensureSchema();
    const { rows: [row] } = await this.query<{
      session: StoredAuthSession; user: UserProfile; revoked_at: Date | string | null;
    }>(`SELECT s.data AS session, u.data AS "user", s.revoked_at
      FROM auth_sessions s JOIN users u ON u.uid = s.uid
      WHERE s.sid = $1 AND s.uid = $2`, [sid, uid]);
    if (!row) return null;
    return { user: row.user, session: {
      ...row.session, revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : row.session.revokedAt ?? null,
    } };
  }

  async saveSession(session: StoredAuthSession): Promise<void> {
    await this.ensureSchema();
    await this.query(
      `INSERT INTO auth_sessions (sid, uid, provider, created_at, expires_at, revoked_at, data)
       VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6::timestamptz, $7::jsonb)
       ON CONFLICT (sid) DO UPDATE SET
         expires_at = EXCLUDED.expires_at,
         revoked_at = EXCLUDED.revoked_at,
         data = EXCLUDED.data`,
      [
        session.sid,
        session.uid,
        session.provider,
        session.createdAt,
        session.expiresAt,
        session.revokedAt ?? null,
        JSON.stringify(session),
      ]
    );
  }

  async revokeSession(sid: string): Promise<void> {
    await this.ensureSchema();
    const now = new Date().toISOString();
    await this.query(
      `UPDATE auth_sessions
       SET revoked_at = $2::timestamptz,
           data = jsonb_set(data, '{revokedAt}', to_jsonb($2::text), true)
       WHERE sid = $1`,
      [sid, now]
    );
  }

  async revokeAllUserSessions(uid: string): Promise<void> {
    await this.ensureSchema();
    const now = new Date().toISOString();
    await this.query(
      `UPDATE auth_sessions
       SET revoked_at = $2::timestamptz,
           data = jsonb_set(data, '{revokedAt}', to_jsonb($2::text), true)
       WHERE uid = $1 AND revoked_at IS NULL`,
      [uid, now]
    );
  }

  async createUserWithCredentialAndSession(params: {
    user: UserProfile;
    credential?: StoredAuthCredential;
    session: StoredAuthSession;
  }): Promise<void> {
    try {
      await this.withTransaction(async (tx) => {
        const normalizedEmail = params.user.email.trim().toLowerCase();
        const normalizedUser: UserProfile = {
          ...params.user,
          email: normalizedEmail,
        };

        await tx.query(
          `INSERT INTO users (
             uid, email, role, email_verified, teacher_verified, share_progress, data, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz, $9::timestamptz)`,
          [
            normalizedUser.uid,
            normalizedEmail,
            normalizedUser.role,
            Boolean(normalizedUser.emailVerified),
            Boolean(normalizedUser.teacherVerified),
            Boolean(normalizedUser.shareProgressWithClassrooms),
            JSON.stringify(normalizedUser),
            normalizedUser.createdAt,
            normalizedUser.updatedAt,
          ]
        );

        if (params.credential) {
          const normCred: StoredAuthCredential = {
            ...params.credential,
            emailNormalized: normalizedEmail,
          };
          await tx.query(
            `INSERT INTO auth_credentials (uid, email_normalized, password_hash, data, updated_at)
             VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)`,
            [
              normCred.uid,
              normCred.emailNormalized,
              normCred.passwordHash,
              JSON.stringify(normCred),
              normCred.updatedAt,
            ]
          );
        }

        await tx.query(
          `INSERT INTO auth_sessions (sid, uid, provider, created_at, expires_at, revoked_at, data)
           VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6::timestamptz, $7::jsonb)`,
          [
            params.session.sid,
            params.session.uid,
            params.session.provider,
            params.session.createdAt,
            params.session.expiresAt,
            params.session.revokedAt ?? null,
            JSON.stringify(params.session),
          ]
        );
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new PostgresUniqueViolationError(
          "An account with this email address already exists. Please sign in instead.",
          err.constraint
        );
      }
      throw err;
    }
  }

  async consumeEmailVerificationAtomic(params: {
    uid?: string;
    email?: string;
    codeHash?: string;
    tokenHash?: string;
    maxAttempts: number;
  }): Promise<ConsumeEmailVerificationResult> {
    return this.withTransaction(async (tx) => {
      const userRes = params.uid
        ? await tx.query<{ data: UserProfile }>(
            "SELECT data FROM users WHERE uid = $1 FOR UPDATE",
            [params.uid]
          )
        : await tx.query<{ data: UserProfile }>(
            "SELECT data FROM users WHERE LOWER(email) = $1 FOR UPDATE",
            [(params.email ?? "").trim().toLowerCase()]
          );

      const user = userRes.rows[0]?.data;
      if (!user) {
        return { outcome: "not_found" };
      }
      if (user.emailVerified) {
        return { outcome: "already_verified", user };
      }

      const credRes = await tx.query<{ data: StoredAuthCredential }>(
        "SELECT data FROM auth_credentials WHERE uid = $1 FOR UPDATE",
        [user.uid]
      );
      const cred = credRes.rows[0]?.data;
      if (!cred) {
        return { outcome: "not_found" };
      }

      const expiresMs = cred.verificationCodeExpiresAt
        ? new Date(cred.verificationCodeExpiresAt).getTime()
        : 0;
      if (!expiresMs || expiresMs <= Date.now()) {
        return { outcome: "expired" };
      }

      const attempts = cred.verificationAttempts ?? 0;
      if (attempts >= params.maxAttempts) {
        return { outcome: "locked", exhaustedNow: false };
      }

      const codeValid = Boolean(
        params.codeHash &&
          cred.verificationCodeHash &&
          timingSafeHexEquals(params.codeHash, cred.verificationCodeHash)
      );
      const tokenValid = Boolean(
        params.tokenHash &&
          cred.verificationTokenHash &&
          timingSafeHexEquals(params.tokenHash, cred.verificationTokenHash)
      );

      const now = new Date().toISOString();

      if (!codeValid && !tokenValid) {
        const nextAttempts = attempts + 1;
        const exhausted = nextAttempts >= params.maxAttempts;
        const updatedCred: StoredAuthCredential = {
          ...cred,
          verificationAttempts: nextAttempts,
          ...(exhausted
            ? {
                verificationCodeHash: null,
                verificationTokenHash: null,
                verificationCodeExpiresAt: null,
              }
            : {}),
          updatedAt: now,
        };
        await tx.query(
          "UPDATE auth_credentials SET data = $2::jsonb, updated_at = $3::timestamptz WHERE uid = $1",
          [user.uid, JSON.stringify(updatedCred), now]
        );
        return {
          outcome: exhausted ? "locked" : "invalid_code",
          exhaustedNow: exhausted,
        };
      }

      const updatedUser: UserProfile = {
        ...user,
        emailVerified: true,
        teacherVerified: user.teacherVerified,
        teacherVerificationStatus: user.teacherVerificationStatus,
        updatedAt: now,
      };
      const clearedCred: StoredAuthCredential = {
        ...cred,
        verificationCodeHash: null,
        verificationTokenHash: null,
        verificationCodeExpiresAt: null,
        verificationAttempts: 0,
        updatedAt: now,
      };

      await tx.query(
        `UPDATE users
         SET email_verified = TRUE,
             data = $2::jsonb,
             updated_at = $3::timestamptz
         WHERE uid = $1`,
        [user.uid, JSON.stringify(updatedUser), now]
      );
      await tx.query(
        "UPDATE auth_credentials SET data = $2::jsonb, updated_at = $3::timestamptz WHERE uid = $1",
        [user.uid, JSON.stringify(clearedCred), now]
      );

      return { outcome: "verified", user: updatedUser };
    });
  }

  async issueResendVerificationAtomic(params: {
    uid: string;
    cooldownSeconds: number;
    codeHash: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<IssueResendVerificationResult> {
    return this.withTransaction(async (tx) => {
      const userRes = await tx.query<{ data: UserProfile }>(
        "SELECT data FROM users WHERE uid = $1 FOR UPDATE",
        [params.uid]
      );
      const user = userRes.rows[0]?.data;
      if (!user) return { outcome: "not_found" };
      if (user.emailVerified) return { outcome: "already_verified", user };

      const credRes = await tx.query<{ data: StoredAuthCredential }>(
        "SELECT data FROM auth_credentials WHERE uid = $1 FOR UPDATE",
        [params.uid]
      );
      const cred = credRes.rows[0]?.data;
      if (!cred) return { outcome: "not_found" };

      const cooldownMs = params.cooldownSeconds * 1000;
      if (cred.lastVerificationSentAt) {
        const elapsed = Date.now() - new Date(cred.lastVerificationSentAt).getTime();
        if (elapsed < cooldownMs) {
          return {
            outcome: "cooldown",
            retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000)),
          };
        }
      }

      const now = new Date().toISOString();
      const updatedCred: StoredAuthCredential = {
        ...cred,
        verificationCodeHash: params.codeHash,
        verificationTokenHash: params.tokenHash,
        verificationCodeExpiresAt: params.expiresAt,
        verificationAttempts: 0,
        lastVerificationSentAt: now,
        updatedAt: now,
      };

      await tx.query(
        "UPDATE auth_credentials SET data = $2::jsonb, updated_at = $3::timestamptz WHERE uid = $1",
        [params.uid, JSON.stringify(updatedCred), now]
      );

      return { outcome: "sent", user };
    });
  }

  async issuePasswordResetAtomic(params: {
    email: string;
    cooldownSeconds: number;
    resetTokenHash: string;
    expiresAt: string;
  }): Promise<IssuePasswordResetResult> {
    return this.withTransaction(async (tx) => {
      const norm = params.email.trim().toLowerCase();
      const userRes = await tx.query<{ data: UserProfile }>(
        "SELECT data FROM users WHERE LOWER(email) = $1 FOR UPDATE",
        [norm]
      );
      const user = userRes.rows[0]?.data;
      if (!user) return { outcome: "not_found" };

      const credRes = await tx.query<{ data: StoredAuthCredential }>(
        "SELECT data FROM auth_credentials WHERE uid = $1 FOR UPDATE",
        [user.uid]
      );
      const cred = credRes.rows[0]?.data;
      if (!cred) return { outcome: "not_found" };

      const cooldownMs = params.cooldownSeconds * 1000;
      if (cred.lastResetSentAt) {
        const elapsed = Date.now() - new Date(cred.lastResetSentAt).getTime();
        if (elapsed < cooldownMs) {
          return { outcome: "cooldown" };
        }
      }

      const now = new Date().toISOString();
      const updatedCred: StoredAuthCredential = {
        ...cred,
        resetTokenHash: params.resetTokenHash,
        resetTokenExpiresAt: params.expiresAt,
        lastResetSentAt: now,
        updatedAt: now,
      };

      await tx.query(
        "UPDATE auth_credentials SET data = $2::jsonb, updated_at = $3::timestamptz WHERE uid = $1",
        [user.uid, JSON.stringify(updatedCred), now]
      );

      return { outcome: "issued", user };
    });
  }

  async consumePasswordResetAtomic(params: {
    email: string;
    tokenHash: string;
    newPasswordHash: string;
  }): Promise<ConsumePasswordResetResult> {
    return this.withTransaction(async (tx) => {
      const norm = params.email.trim().toLowerCase();
      const userRes = await tx.query<{ data: UserProfile }>(
        "SELECT data FROM users WHERE LOWER(email) = $1 FOR UPDATE",
        [norm]
      );
      const user = userRes.rows[0]?.data;
      if (!user) return { outcome: "invalid" };

      const credRes = await tx.query<{ data: StoredAuthCredential }>(
        "SELECT data FROM auth_credentials WHERE uid = $1 FOR UPDATE",
        [user.uid]
      );
      const cred = credRes.rows[0]?.data;
      if (
        !cred ||
        !cred.resetTokenHash ||
        !cred.resetTokenExpiresAt ||
        new Date(cred.resetTokenExpiresAt).getTime() <= Date.now() ||
        !timingSafeHexEquals(params.tokenHash, cred.resetTokenHash)
      ) {
        return { outcome: "invalid" };
      }

      const now = new Date().toISOString();
      const updatedCred: StoredAuthCredential = {
        ...cred,
        passwordHash: params.newPasswordHash,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        updatedAt: now,
      };

      await tx.query(
        `UPDATE auth_credentials
         SET password_hash = $2,
             data = $3::jsonb,
             updated_at = $4::timestamptz
         WHERE uid = $1`,
        [user.uid, params.newPasswordHash, JSON.stringify(updatedCred), now]
      );

      await tx.query(
        `UPDATE auth_sessions
         SET revoked_at = $2::timestamptz,
             data = jsonb_set(data, '{revokedAt}', to_jsonb($2::text), true)
         WHERE uid = $1 AND revoked_at IS NULL`,
        [user.uid, now]
      );

      return { outcome: "reset", user };
    });
  }

  async rotatePasswordAndRevokeSessionsAtomic(params: {
    uid: string;
    newPasswordHash: string;
    newSession: StoredAuthSession;
  }): Promise<void> {
    await this.withTransaction(async (tx) => {
      const credRes = await tx.query<{ data: StoredAuthCredential }>(
        "SELECT data FROM auth_credentials WHERE uid = $1 FOR UPDATE",
        [params.uid]
      );
      const cred = credRes.rows[0]?.data;
      if (!cred) {
        throw new Error("Credential record missing.");
      }

      const now = new Date().toISOString();
      const updatedCred: StoredAuthCredential = {
        ...cred,
        passwordHash: params.newPasswordHash,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        updatedAt: now,
      };

      await tx.query(
        `UPDATE auth_credentials
         SET password_hash = $2,
             data = $3::jsonb,
             updated_at = $4::timestamptz
         WHERE uid = $1`,
        [params.uid, params.newPasswordHash, JSON.stringify(updatedCred), now]
      );

      await tx.query(
        `UPDATE auth_sessions
         SET revoked_at = $2::timestamptz,
             data = jsonb_set(data, '{revokedAt}', to_jsonb($2::text), true)
         WHERE uid = $1 AND revoked_at IS NULL`,
        [params.uid, now]
      );

      await tx.query(
        `INSERT INTO auth_sessions (sid, uid, provider, created_at, expires_at, revoked_at, data)
         VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6::timestamptz, $7::jsonb)`,
        [
          params.newSession.sid,
          params.newSession.uid,
          params.newSession.provider,
          params.newSession.createdAt,
          params.newSession.expiresAt,
          params.newSession.revokedAt ?? null,
          JSON.stringify(params.newSession),
        ]
      );
    });
  }

  // ===========================================================================
  // 2. Classrooms & Enrollments
  // ===========================================================================

  async createClassroom(classroom: Classroom): Promise<void> {
    await this.ensureSchema();
    const normalized: Classroom = {
      ...classroom,
      enrollmentCode: classroom.enrollmentCode.trim().toUpperCase(),
    };
    try {
      await this.query(
        `INSERT INTO classrooms (id, teacher_id, enrollment_code, subject, student_count, created_at, data)
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           subject = EXCLUDED.subject,
           student_count = EXCLUDED.student_count,
           data = EXCLUDED.data`,
        [
          normalized.id,
          normalized.teacherId,
          normalized.enrollmentCode,
          normalized.subject,
          normalized.studentCount,
          normalized.createdAt,
          JSON.stringify(normalized),
        ]
      );
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new PostgresUniqueViolationError(
          "Classroom enrollment code collision.",
          err.constraint
        );
      }
      throw err;
    }
  }

  async getClassroomById(classroomId: string): Promise<Classroom | null> {
    await this.ensureSchema();
    const res = await this.query<{
      data: Classroom;
      student_count: number;
    }>("SELECT data, student_count FROM classrooms WHERE id = $1 LIMIT 1", [
      classroomId,
    ]);
    const row = res.rows[0];
    if (!row) return null;
    return { ...row.data, studentCount: row.student_count };
  }

  async getClassroomByCode(enrollmentCode: string): Promise<Classroom | null> {
    await this.ensureSchema();
    const code = enrollmentCode.trim().toUpperCase();
    const res = await this.query<{
      data: Classroom;
      student_count: number;
    }>(
      "SELECT data, student_count FROM classrooms WHERE UPPER(enrollment_code) = $1 LIMIT 1",
      [code]
    );
    const row = res.rows[0];
    if (!row) return null;
    return { ...row.data, studentCount: row.student_count };
  }

  async listTeacherClassrooms(teacherId: string): Promise<Classroom[]> {
    await this.ensureSchema();
    const res = await this.query<{
      data: Classroom;
      student_count: number;
    }>(
      `SELECT data, student_count
       FROM classrooms
       WHERE teacher_id = $1
       ORDER BY created_at DESC`,
      [teacherId]
    );
    return res.rows.map((r) => ({ ...r.data, studentCount: r.student_count }));
  }

  async createEnrollment(enrollment: Enrollment): Promise<Enrollment> {
    return this.withTransaction(async (tx) => {
      await tx.query("SELECT id FROM classrooms WHERE id = $1 FOR UPDATE", [
        enrollment.classroomId,
      ]);
      const inserted = await tx.query<{ data: Enrollment }>(
        `INSERT INTO enrollments (classroom_id, student_id, share_assessments, joined_at, data)
         VALUES ($1, $2, $3, $4::timestamptz, $5::jsonb)
         ON CONFLICT (classroom_id, student_id) DO NOTHING RETURNING data`,
        [
          enrollment.classroomId,
          enrollment.studentId,
          Boolean(enrollment.shareAssessments),
          enrollment.joinedAt,
          JSON.stringify(enrollment),
        ]
      );

      if (!inserted.rows[0]) {
        const existing = await tx.query<{ data: Enrollment }>(
          "SELECT data FROM enrollments WHERE classroom_id = $1 AND student_id = $2",
          [enrollment.classroomId, enrollment.studentId]
        );
        if (!existing.rows[0]) throw new Error("Enrollment changed during insertion.");
        return existing.rows[0].data;
      }

      await tx.query(
        `WITH cnt AS (
           SELECT COUNT(*)::int AS total FROM enrollments WHERE classroom_id = $1
         )
         UPDATE classrooms
         SET student_count = cnt.total,
             data = jsonb_set(classrooms.data, '{studentCount}', to_jsonb(cnt.total), true)
         FROM cnt
         WHERE classrooms.id = $1`,
        [enrollment.classroomId]
      );
      return inserted.rows[0].data;
    });
  }

  async updateEnrollmentConsent(enrollment: Enrollment, consent: NonNullable<Enrollment["consent"]>): Promise<Enrollment | null> {
    await this.ensureSchema();
    const res = await this.query<{ data: Enrollment }>(
      `UPDATE enrollments
       SET share_assessments = $5, data = jsonb_set(jsonb_set(data, '{consent}', $6::jsonb), '{shareAssessments}', to_jsonb($5::boolean))
       WHERE classroom_id = $1 AND student_id = $2 AND data->>'id' = $3
         AND (data #>> '{consent,id}') IS NOT DISTINCT FROM $4::text
       RETURNING data`,
      [enrollment.classroomId, enrollment.studentId, enrollment.id, enrollment.consent?.id ?? null, consent.granted, JSON.stringify(consent)],
    );
    return res.rows[0]?.data ?? null;
  }

  async removeEnrollment(
    classroomId: string,
    studentId: string
  ): Promise<boolean> {
    return this.withTransaction(async (tx) => {
      await tx.query("SELECT id FROM classrooms WHERE id = $1 FOR UPDATE", [
        classroomId,
      ]);
      const del = await tx.query(
        "DELETE FROM enrollments WHERE classroom_id = $1 AND student_id = $2",
        [classroomId, studentId]
      );
      if ((del.rowCount ?? 0) === 0) {
        return false;
      }

      await tx.query(
        `WITH cnt AS (
           SELECT COUNT(*)::int AS total FROM enrollments WHERE classroom_id = $1
         )
         UPDATE classrooms
         SET student_count = cnt.total,
             data = jsonb_set(classrooms.data, '{studentCount}', to_jsonb(cnt.total), true)
         FROM cnt
         WHERE classrooms.id = $1`,
        [classroomId]
      );
      return true;
    });
  }

  async listStudentEnrollments(studentId: string): Promise<Enrollment[]> {
    await this.ensureSchema();
    const res = await this.query<{ data: Enrollment }>(
      `SELECT data
       FROM enrollments
       WHERE student_id = $1
       ORDER BY joined_at DESC`,
      [studentId]
    );
    return res.rows.map((r) => r.data);
  }

  async listClassroomEnrollments(classroomId: string): Promise<Enrollment[]> {
    await this.ensureSchema();
    const res = await this.query<{ data: Enrollment }>(
      `SELECT data
       FROM enrollments
       WHERE classroom_id = $1
       ORDER BY joined_at DESC`,
      [classroomId]
    );
    return res.rows.map((r) => r.data);
  }

  async getEnrollment(
    classroomId: string,
    studentId: string
  ): Promise<Enrollment | null> {
    await this.ensureSchema();
    const res = await this.query<{ data: Enrollment }>(
      "SELECT data FROM enrollments WHERE classroom_id = $1 AND student_id = $2 LIMIT 1",
      [classroomId, studentId]
    );
    return res.rows[0]?.data ?? null;
  }

  // ===========================================================================
  // 3. Assessments, Attempts, Results, Mastery, Roadmaps, Papers & Tutor
  // ===========================================================================

  async saveStudentAssessment(
    ownerUserId: string,
    assessment: Assessment
  ): Promise<void> {
    await this.ensureSchema();
    const now = assessment.updatedAt ?? new Date().toISOString();
    const stored: Assessment = {
      ...assessment,
      ownerUserId,
      updatedAt: now,
    };
    await this.query(
      `INSERT INTO assessments (
         id, owner_user_id, mode, lifecycle_status, attempt_number, completed_result_id, created_at, updated_at, data
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         lifecycle_status = EXCLUDED.lifecycle_status,
         attempt_number = EXCLUDED.attempt_number,
         completed_result_id = EXCLUDED.completed_result_id,
         updated_at = EXCLUDED.updated_at,
         data = EXCLUDED.data
       WHERE assessments.owner_user_id = $2`,
      [
        stored.id,
        ownerUserId,
        stored.mode,
        stored.lifecycleStatus ?? "ready",
        stored.attemptNumber ?? 1,
        stored.completedResultId ?? null,
        stored.createdAt,
        now,
        JSON.stringify(stored),
      ]
    );
  }

  async getStudentAssessment(
    ownerUserId: string,
    assessmentId: string
  ): Promise<Assessment | null> {
    await this.ensureSchema();
    const res = await this.query<{ data: Assessment }>(
      "SELECT data FROM assessments WHERE id = $1 AND owner_user_id = $2 LIMIT 1",
      [assessmentId, ownerUserId]
    );
    return res.rows[0]?.data ?? null;
  }

  async listStudentAssessments(ownerUserId: string): Promise<Assessment[]> {
    await this.ensureSchema();
    const res = await this.query<{ data: Assessment }>(
      `SELECT data
       FROM assessments
       WHERE owner_user_id = $1
       ORDER BY created_at DESC`,
      [ownerUserId]
    );
    return res.rows.map((r) => r.data);
  }

  async updateStudentAssessmentLifecycle(
    ownerUserId: string,
    assessmentId: string,
    status: AssessmentLifecycleStatus,
    extra?: Partial<Assessment>
  ): Promise<Assessment | null> {
    return this.withTransaction(async (tx) => {
      const existingRes = await tx.query<{ data: Assessment }>(
        "SELECT data FROM assessments WHERE id = $1 AND owner_user_id = $2 FOR UPDATE",
        [assessmentId, ownerUserId]
      );
      const existing = existingRes.rows[0]?.data;
      if (!existing) return null;
      if (existing.lifecycleStatus === "completed" || existing.lifecycleStatus === "abandoned") {
        return existing;
      }

      const now = new Date().toISOString();
      const updated: Assessment = {
        ...existing,
        ...extra,
        ownerUserId,
        lifecycleStatus: status,
        updatedAt: now,
      };

      await tx.query(
        `UPDATE assessments
         SET lifecycle_status = $3,
             completed_result_id = $4,
             updated_at = $5::timestamptz,
             data = $6::jsonb
         WHERE id = $1 AND owner_user_id = $2`,
        [
          assessmentId,
          ownerUserId,
          status,
          updated.completedResultId ?? null,
          now,
          JSON.stringify(updated),
        ]
      );
      await this.writeAttempt({
        id: `attempt_${assessmentId}`,
        assessmentId,
        ownerUserId,
        attemptNumber: updated.attemptNumber ?? 1,
        status,
        startedAt: updated.createdAt,
        updatedAt: now,
        completedAt: status === "completed" ? now : null,
        resultId: updated.completedResultId ?? null,
        lastError: updated.lastEvaluationError ?? null,
      }, tx);
      return updated;
    });
  }

  async saveAttempt(attempt: AssessmentAttemptRecord): Promise<void> {
    await this.ensureSchema();
    await this.writeAttempt(attempt);
  }

  private async writeAttempt(attempt: AssessmentAttemptRecord, tx?: PoolClient): Promise<void> {
    const sql = `INSERT INTO assessment_attempts (
         id, assessment_id, owner_user_id, attempt_number, status, result_id, started_at, updated_at, completed_at, data
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9::timestamptz, $10::jsonb)
       ON CONFLICT (owner_user_id, assessment_id) DO UPDATE SET
         status = EXCLUDED.status,
         result_id = EXCLUDED.result_id,
         updated_at = EXCLUDED.updated_at,
         completed_at = EXCLUDED.completed_at,
         data = EXCLUDED.data`;
    const values = [
        attempt.id,
        attempt.assessmentId,
        attempt.ownerUserId,
        attempt.attemptNumber,
        attempt.status,
        attempt.resultId ?? null,
        attempt.startedAt,
        attempt.updatedAt,
        attempt.completedAt ?? null,
        JSON.stringify(attempt),
    ];
    if (tx) await tx.query(sql, values);
    else await this.query(sql, values);
  }

  async getAttemptByAssessment(
    ownerUserId: string,
    assessmentId: string
  ): Promise<AssessmentAttemptRecord | null> {
    await this.ensureSchema();
    const res = await this.query<{ data: AssessmentAttemptRecord }>(
      "SELECT data FROM assessment_attempts WHERE owner_user_id = $1 AND assessment_id = $2 LIMIT 1",
      [ownerUserId, assessmentId]
    );
    return res.rows[0]?.data ?? null;
  }

  async saveCompletedEvaluation(params: {
    ownerUserId: string;
    assessment: Assessment;
    result: AssessmentResult;
    masteryProfile: ConceptMasteryRecord[];
    revisionPlan: StoredRevisionPlan;
  }): Promise<void> {
    await this.withTransaction(async (tx) => {
      // Serialize saves even when the assessment was restored from a grading vault.
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        JSON.stringify([params.ownerUserId, params.assessment.id]),
      ]);
      const dupCheck = await tx.query<{ data: AssessmentResult }>(
        "SELECT data FROM assessment_results WHERE owner_user_id = $1 AND assessment_id = $2 ORDER BY submitted_at DESC LIMIT 1",
        [params.ownerUserId, params.assessment.id]
      );
      if (dupCheck.rows[0]) throw new EvaluationAlreadySavedError(dupCheck.rows[0].data);

      const now = new Date().toISOString();
      const completedAssessment: Assessment = {
        ...params.assessment,
        ownerUserId: params.ownerUserId,
        lifecycleStatus: "completed",
        completedResultId: params.result.id,
        lastEvaluationError: null,
        updatedAt: now,
      };

      await tx.query(
        `INSERT INTO assessments (
           id, owner_user_id, mode, lifecycle_status, attempt_number, completed_result_id, created_at, updated_at, data
         ) VALUES ($1, $2, $3, 'completed', $4, $5, $6::timestamptz, $7::timestamptz, $8::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           lifecycle_status = 'completed',
           completed_result_id = EXCLUDED.completed_result_id,
           updated_at = EXCLUDED.updated_at,
           data = EXCLUDED.data
         WHERE assessments.owner_user_id = $2`,
        [
          completedAssessment.id,
          params.ownerUserId,
          completedAssessment.mode,
          completedAssessment.attemptNumber ?? 1,
          params.result.id,
          completedAssessment.createdAt,
          now,
          JSON.stringify(completedAssessment),
        ]
      );

      const attemptRecord: AssessmentAttemptRecord = {
        id: `attempt_${params.assessment.id}`,
        assessmentId: params.assessment.id,
        ownerUserId: params.ownerUserId,
        attemptNumber: params.assessment.attemptNumber ?? 1,
        status: "completed",
        startedAt: params.assessment.createdAt,
        updatedAt: now,
        completedAt: now,
        resultId: params.result.id,
        lastError: null,
      };

      await this.writeAttempt(attemptRecord, tx);

      const storedResult: AssessmentResult = {
        ...params.result,
        ownerUserId: params.ownerUserId,
      };

      await tx.query(
        `INSERT INTO assessment_results (
           id, owner_user_id, assessment_id, shared_with_classroom, is_preview, percentage, submitted_at, data
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::jsonb)`,
        [
          storedResult.id,
          params.ownerUserId,
          storedResult.assessmentId,
          Boolean(storedResult.sharedWithClassroom),
          Boolean(storedResult.isPreview),
          storedResult.percentage,
          storedResult.submittedAt,
          JSON.stringify(storedResult),
        ]
      );

      await tx.query(
        `INSERT INTO mastery_profiles (user_id, updated_at, concepts)
         VALUES ($1, $2::timestamptz, $3::jsonb)
         ON CONFLICT (user_id) DO UPDATE SET
           updated_at = EXCLUDED.updated_at,
           concepts = EXCLUDED.concepts`,
        [params.ownerUserId, now, JSON.stringify(params.masteryProfile)]
      );

      await tx.query(
        `INSERT INTO revision_plans (id, user_id, assessment_id, created_at, data)
         VALUES ($1, $2, $3, $4::timestamptz, $5::jsonb)
         ON CONFLICT (user_id, assessment_id) DO UPDATE SET
           data = EXCLUDED.data`,
        [
          params.revisionPlan.id,
          params.ownerUserId,
          params.assessment.id,
          params.revisionPlan.createdAt,
          JSON.stringify(params.revisionPlan),
        ]
      );
    });
  }

  async listStudentResults(ownerUserId: string): Promise<AssessmentResult[]> {
    await this.ensureSchema();
    const res = await this.query<{ data: AssessmentResult }>(
      `SELECT data
       FROM assessment_results
       WHERE owner_user_id = $1
       ORDER BY submitted_at DESC`,
      [ownerUserId]
    );
    return res.rows.map((r) => r.data);
  }

  async findResultByAssessmentId(
    ownerUserId: string,
    assessmentId: string
  ): Promise<AssessmentResult | null> {
    await this.ensureSchema();
    const res = await this.query<{ data: AssessmentResult }>(
      "SELECT data FROM assessment_results WHERE owner_user_id = $1 AND assessment_id = $2 LIMIT 1",
      [ownerUserId, assessmentId]
    );
    return res.rows[0]?.data ?? null;
  }

  async getMasteryProfile(userId: string): Promise<ConceptMasteryRecord[]> {
    await this.ensureSchema();
    const res = await this.query<{ concepts: ConceptMasteryRecord[] }>(
      "SELECT concepts FROM mastery_profiles WHERE user_id = $1 LIMIT 1",
      [userId]
    );
    return res.rows[0]?.concepts ?? [];
  }

  async saveMasteryProfile(
    userId: string,
    concepts: ConceptMasteryRecord[]
  ): Promise<void> {
    await this.ensureSchema();
    const now = new Date().toISOString();
    await this.query(
      `INSERT INTO mastery_profiles (user_id, updated_at, concepts)
       VALUES ($1, $2::timestamptz, $3::jsonb)
       ON CONFLICT (user_id) DO UPDATE SET
         updated_at = EXCLUDED.updated_at,
         concepts = EXCLUDED.concepts`,
      [userId, now, JSON.stringify(concepts)]
    );
  }

  async listRevisionPlans(userId: string): Promise<StoredRevisionPlan[]> {
    await this.ensureSchema();
    const res = await this.query<{ data: StoredRevisionPlan }>(
      `SELECT data
       FROM revision_plans
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [userId]
    );
    return res.rows.map((r) => r.data);
  }

  async publishClassroomAssignment(teacherId: string, input: ExamPublication) {
    return this.withTransaction(client => publishAssignment(client, teacherId, input));
  }

  async listClassroomAssignments(teacherId: string) {
    return this.withTransaction(client => listPublishedAssignments(client, teacherId));
  }

  async withExamStudentTransaction<T>(operation: (tx: ExamTransaction) => Promise<T>) {
    return this.withTransaction(operation);
  }

  async saveQuestionPaper(teacherId: string, paper: Assessment): Promise<void> {
    await this.ensureSchema();
    const now = paper.updatedAt ?? new Date().toISOString();
    const stored: Assessment = {
      ...paper,
      ownerUserId: teacherId,
      updatedAt: now,
    };
    await this.query(
      `INSERT INTO question_papers (
         id, owner_user_id, subject, educator_approved, created_at, updated_at, data
       ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         subject = EXCLUDED.subject,
         educator_approved = EXCLUDED.educator_approved,
         updated_at = EXCLUDED.updated_at,
         data = EXCLUDED.data
       WHERE question_papers.owner_user_id = $2`,
      [
        stored.id,
        teacherId,
        stored.subject,
        Boolean(stored.educatorApproved),
        stored.createdAt,
        now,
        JSON.stringify(stored),
      ]
    );
  }

  async listQuestionPapers(teacherId: string): Promise<Assessment[]> {
    await this.ensureSchema();
    const res = await this.query<{ data: Assessment }>(
      `SELECT data
       FROM question_papers
       WHERE owner_user_id = $1
       ORDER BY created_at DESC`,
      [teacherId]
    );
    return res.rows.map((r) => r.data);
  }

  async getQuestionPaper(
    teacherId: string,
    paperId: string
  ): Promise<Assessment | null> {
    await this.ensureSchema();
    const res = await this.query<{ data: Assessment }>(
      "SELECT data FROM question_papers WHERE id = $1 AND owner_user_id = $2 LIMIT 1",
      [paperId, teacherId]
    );
    return res.rows[0]?.data ?? null;
  }

  async getTutorConversation(userId: string): Promise<TutorChatMessage[]> {
    await this.ensureSchema();
    const res = await this.query<{ messages: TutorChatMessage[] }>(
      "SELECT messages FROM tutor_conversations WHERE user_id = $1 LIMIT 1",
      [userId]
    );
    return res.rows[0]?.messages ?? [];
  }

  async saveTutorConversation(
    userId: string,
    messages: TutorChatMessage[]
  ): Promise<void> {
    await this.ensureSchema();
    const now = new Date().toISOString();
    const bounded = messages.slice(-50);
    await this.query(
      `INSERT INTO tutor_conversations (user_id, updated_at, messages)
       VALUES ($1, $2::timestamptz, $3::jsonb)
       ON CONFLICT (user_id) DO UPDATE SET
         updated_at = EXCLUDED.updated_at,
         messages = EXCLUDED.messages`,
      [userId, now, JSON.stringify(bounded)]
    );
  }

  // ===========================================================================
  // 4. Scoped Workspace Deletion, Distributed Rate Limiting & Concurrency Locks
  // ===========================================================================

  async clearUserWorkspaceData(uid: string): Promise<WorkspaceDeletionSummary> {
    return this.withTransaction(async (tx) => {
      const delResults = await tx.query(
        "DELETE FROM assessment_results WHERE owner_user_id = $1",
        [uid]
      );
      await tx.query("DELETE FROM assessment_attempts WHERE owner_user_id = $1", [
        uid,
      ]);
      const delAssess = await tx.query(
        "DELETE FROM assessments WHERE owner_user_id = $1",
        [uid]
      );
      await tx.query("DELETE FROM revision_plans WHERE user_id = $1", [uid]);
      await tx.query("DELETE FROM mastery_profiles WHERE user_id = $1", [uid]);
      await tx.query("DELETE FROM tutor_conversations WHERE user_id = $1", [uid]);
      const delPapers = await tx.query(
        "DELETE FROM question_papers WHERE owner_user_id = $1",
        [uid]
      );
      await tx.query("DELETE FROM evaluation_locks WHERE owner_user_id = $1", [
        uid,
      ]);

      return {
        deletedAssessments: delAssess.rowCount ?? 0,
        deletedResults: delResults.rowCount ?? 0,
        deletedPapers: delPapers.rowCount ?? 0,
      };
    });
  }

  async consumeRateLimit(params: {
    bucketKey: string;
    limit: number;
    windowSeconds?: number;
  }): Promise<RateLimitConsumptionResult> {
    await this.ensureSchema();
    const windowSec = params.windowSeconds ?? 60;
    const res = await this.query<{ hit_count: number; retry_after: number }>(
      `WITH current_window AS (
         SELECT date_bin(make_interval(secs => $2), statement_timestamp(), '1970-01-01T00:00:00Z'::timestamptz) AS start
       ), counter AS (
         INSERT INTO rate_limit_counters (bucket_key, window_start, hit_count, expires_at)
         SELECT $1, start, 1, start + make_interval(secs => $2 * 2) FROM current_window
         ON CONFLICT (bucket_key, window_start) DO UPDATE
           SET hit_count = rate_limit_counters.hit_count + 1
         RETURNING hit_count
       ), cleanup AS (
         DELETE FROM rate_limit_counters
         WHERE (bucket_key, window_start) IN (
           SELECT bucket_key, window_start FROM rate_limit_counters
           WHERE $3 AND expires_at < statement_timestamp()
           ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
         )
       )
       SELECT hit_count,
         GREATEST(1, CEIL(EXTRACT(EPOCH FROM start + make_interval(secs => $2) - statement_timestamp())))::int AS retry_after
       FROM counter CROSS JOIN current_window`,
      [params.bucketKey, windowSec, Math.random() < 0.02]
    );

    const count = res.rows[0];
    if (!count) throw new DatabaseConfigError(DATABASE_UNAVAILABLE);
    const hits = count.hit_count;
    if (hits > params.limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: count.retry_after,
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, params.limit - hits),
      retryAfterSeconds: 0,
    };
  }

  async acquireEvaluationLock(params: {
    ownerUserId: string;
    assessmentId: string;
    ttlSeconds?: number;
    lockedAt?: string;
  }): Promise<boolean> {
    await this.ensureSchema();
    const ttl = params.ttlSeconds ?? 180;
    const lockKey = `${params.ownerUserId}::${params.assessmentId}`;
    const res = await this.query<{ lock_key: string }>(
      `INSERT INTO evaluation_locks (lock_key, owner_user_id, assessment_id, locked_at, expires_at)
       VALUES ($1, $2, $3, COALESCE($5::timestamptz, NOW()), NOW() + make_interval(secs => $4))
       ON CONFLICT (lock_key) DO UPDATE
         SET locked_at = EXCLUDED.locked_at, expires_at = EXCLUDED.expires_at
         WHERE evaluation_locks.expires_at <= NOW()
       RETURNING lock_key`,
      [lockKey, params.ownerUserId, params.assessmentId, ttl, params.lockedAt ?? null]
    );

    return (res.rowCount ?? 0) > 0;
  }

  async releaseEvaluationLock(params: {
    ownerUserId: string;
    assessmentId: string;
    lockedAt?: string;
  }): Promise<void> {
    await this.ensureSchema();
    const lockKey = `${params.ownerUserId}::${params.assessmentId}`;
    await this.query(
      "DELETE FROM evaluation_locks WHERE lock_key = $1 AND ($2::timestamptz IS NULL OR locked_at = $2)",
      [lockKey, params.lockedAt ?? null]
    );
  }
}
