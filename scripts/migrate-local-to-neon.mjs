#!/usr/bin/env node
/**
 * UniTest 2.0 — Safe, Idempotent Local-to-NeonDB Migration Utility
 *
 * Modes:
 *   1. Dry Run (default, read-only, zero DB writes):
 *      node scripts/migrate-local-to-neon.mjs --dry-run
 *
 *   2. Production Import (requires explicit user approval flags + DATABASE_URL):
 *      node scripts/migrate-local-to-neon.mjs --execute --confirm-production-import
 *
 * Security & Data Hygiene Guarantees:
 * - NEVER modifies or deletes `.data/unitest-db.json`.
 * - NEVER logs or prints email addresses, full names, password hashes, tokens, or connection URLs.
 * - Excludes all local `authSessions` so moving to production requires a clean sign-in.
 * - Scrubs any residual `verificationCodeHash`, `verificationTokenHash`, and `resetTokenHash`
 *   fields on migrated `authCredentials` while preserving `scrypt$` password hashes verbatim.
 * - Validates referential integrity across all foreign keys prior to any database write.
 * - Runs inside an interactive PostgreSQL transaction (`BEGIN ... COMMIT` / `ROLLBACK`) with
 *   `ON CONFLICT DO NOTHING` idempotency so re-running never duplicates or overwrites production data.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = ws;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const SOURCE_DB_PATH = path.resolve(
  ROOT_DIR,
  process.env.UNITEST_LOCAL_DB_PATH?.trim() || ".data/unitest-db.json"
);
const BACKUP_DIR = path.resolve(ROOT_DIR, ".data/backups");
const SCHEMA_SQL_PATH = path.resolve(ROOT_DIR, "db/migrations/001_initial_schema.sql");

function loadEnvLocalIfPresent() {
  const envLocalPath = path.resolve(ROOT_DIR, ".env.local");
  if (!fs.existsSync(envLocalPath)) return;
  const content = fs.readFileSync(envLocalPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function isSyntheticTestEmail(email) {
  const lower = String(email || "").trim().toLowerCase();
  return (
    lower.endsWith("@unitest.edu") ||
    lower.endsWith("@example.com") ||
    lower.endsWith("@test.local") ||
    lower.endsWith("@student.edu") ||
    lower.endsWith("@college.edu")
  );
}

function computeSha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function ensurePreMigrationBackup(rawBuffer, sourceSha256) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const existingBackups = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith("unitest-db.backup.") && f.endsWith(".json"))
    .sort();

  for (const fileName of existingBackups) {
    const fullPath = path.join(BACKUP_DIR, fileName);
    const buf = fs.readFileSync(fullPath);
    if (computeSha256(buf) === sourceSha256) {
      return {
        backupPath: path.relative(ROOT_DIR, fullPath).replace(/\\/g, "/"),
        reusedExisting: true,
      };
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const targetPath = path.join(BACKUP_DIR, `unitest-db.backup.${stamp}.json`);
  fs.writeFileSync(targetPath, rawBuffer);
  return {
    backupPath: path.relative(ROOT_DIR, targetPath).replace(/\\/g, "/"),
    reusedExisting: false,
  };
}

function analyzeAndValidateLocalDb(parsed) {
  const errors = [];
  const warnings = [];

  const users = Object.values(parsed.users ?? {});
  const credentials = Object.values(parsed.authCredentials ?? {});
  const sessions = Object.values(parsed.authSessions ?? {});
  const classrooms = Object.values(parsed.classrooms ?? {});
  const enrollments = Object.values(parsed.enrollments ?? {});
  const assessments = Object.values(parsed.assessments ?? {});
  const attempts = Object.values(parsed.assessmentAttempts ?? {});
  const results = Object.values(parsed.assessmentResults ?? {});
  const masteryProfiles = Object.values(parsed.masteryProfiles ?? {});
  const revisionPlans = Object.values(parsed.revisionPlans ?? {});
  const questionPapers = Object.values(parsed.questionPapers ?? {});
  const tutorConversations = Object.values(parsed.tutorConversations ?? {});

  const userMap = new Map();
  const seenEmails = new Set();
  let syntheticUsersCount = 0;

  for (const u of users) {
    if (!u.uid || !u.email || !u.fullName || !["student", "teacher"].includes(u.role)) {
      errors.push(`Invalid user record structure for uid=${u.uid || "unknown"}`);
      continue;
    }
    const normEmail = String(u.email).trim().toLowerCase();
    if (seenEmails.has(normEmail)) {
      errors.push(`Duplicate normalized email detected on user uid=${u.uid}`);
      continue;
    }
    seenEmails.add(normEmail);
    if (isSyntheticTestEmail(normEmail)) {
      syntheticUsersCount++;
    }
    userMap.set(u.uid, { ...u, email: normEmail });
  }

  const sanitizedCredentials = [];
  let scrubbedChallengeFieldsCount = 0;

  for (const c of credentials) {
    const owner = userMap.get(c.uid);
    if (!owner) {
      errors.push(`Orphan authCredential without matching user: uid=${c.uid}`);
      continue;
    }
    if (!String(c.passwordHash || "").startsWith("scrypt$")) {
      errors.push(`Unsupported passwordHash format on uid=${c.uid}`);
      continue;
    }
    if (
      c.verificationCodeHash ||
      c.verificationTokenHash ||
      c.resetTokenHash ||
      c.verificationCodeExpiresAt ||
      c.resetTokenExpiresAt
    ) {
      scrubbedChallengeFieldsCount++;
    }
    sanitizedCredentials.push({
      uid: c.uid,
      emailNormalized: owner.email,
      passwordHash: c.passwordHash,
      // Scrub ephemeral single-use verification & password-reset challenges before prod import
      verificationCodeHash: null,
      verificationTokenHash: null,
      verificationCodeExpiresAt: null,
      verificationAttempts: 0,
      lastVerificationSentAt: null,
      resetTokenHash: null,
      resetTokenExpiresAt: null,
      lastResetSentAt: null,
      updatedAt: c.updatedAt || new Date().toISOString(),
    });
  }

  const nowMs = Date.now();
  let expiredOrRevokedSessions = 0;
  let unexpiredLocalSessionsExcluded = 0;
  for (const s of sessions) {
    const expMs = s.expiresAt ? new Date(s.expiresAt).getTime() : 0;
    if (s.revokedAt || expMs <= nowMs) {
      expiredOrRevokedSessions++;
    } else {
      unexpiredLocalSessionsExcluded++;
    }
  }

  const classroomMap = new Map();
  const seenCodes = new Set();
  for (const cls of classrooms) {
    const teacher = userMap.get(cls.teacherId);
    if (!teacher || teacher.role !== "teacher") {
      errors.push(`Classroom ${cls.id} references missing/non-teacher uid=${cls.teacherId}`);
      continue;
    }
    const code = String(cls.enrollmentCode || "").trim().toUpperCase();
    if (!code || seenCodes.has(code)) {
      errors.push(`Classroom ${cls.id} has missing or duplicate enrollmentCode`);
      continue;
    }
    seenCodes.add(code);
    classroomMap.set(cls.id, { ...cls, enrollmentCode: code });
  }

  const validEnrollments = [];
  for (const e of enrollments) {
    if (!classroomMap.has(e.classroomId)) {
      errors.push(`Enrollment references missing classroomId=${e.classroomId}`);
      continue;
    }
    const student = userMap.get(e.studentId);
    if (!student || student.role !== "student") {
      errors.push(`Enrollment references missing/non-student uid=${e.studentId}`);
      continue;
    }
    validEnrollments.push(e);
  }

  const assessmentMap = new Map();
  for (const a of assessments) {
    if (!a.id || !a.ownerUserId || !userMap.has(a.ownerUserId)) {
      errors.push(`Assessment ${a.id || "unknown"} references missing ownerUserId`);
      continue;
    }
    if (!Array.isArray(a.questions) || a.questions.length === 0) {
      errors.push(`Assessment ${a.id} has empty questions array`);
      continue;
    }
    assessmentMap.set(a.id, a);
  }

  const validAttempts = [];
  for (const att of attempts) {
    if (!userMap.has(att.ownerUserId) || !assessmentMap.has(att.assessmentId)) {
      errors.push(
        `Attempt ${att.id} has broken FK (owner=${att.ownerUserId}, assessment=${att.assessmentId})`
      );
      continue;
    }
    validAttempts.push(att);
  }

  const validResults = [];
  const seenResultPairs = new Set();
  for (const r of results) {
    if (!userMap.has(r.ownerUserId) || !assessmentMap.has(r.assessmentId)) {
      errors.push(
        `AssessmentResult ${r.id} has broken FK (owner=${r.ownerUserId}, assessment=${r.assessmentId})`
      );
      continue;
    }
    const pairKey = `${r.ownerUserId}::${r.assessmentId}`;
    if (seenResultPairs.has(pairKey)) {
      warnings.push(`Duplicate result for (${pairKey}) skipped: id=${r.id}`);
      continue;
    }
    seenResultPairs.add(pairKey);
    validResults.push(r);
  }

  const validMasteryProfiles = [];
  for (const mp of masteryProfiles) {
    if (!mp.userId || !userMap.has(mp.userId)) {
      errors.push(`MasteryProfile references missing userId=${mp.userId}`);
      continue;
    }
    const concepts = Array.isArray(mp.concepts) ? mp.concepts : [];
    for (const c of concepts) {
      if (
        c.masteryScore !== null &&
        c.masteryScore !== undefined &&
        (c.masteryScore < 0 || c.masteryScore > 100)
      ) {
        errors.push(`Out-of-bounds masteryScore on userId=${mp.userId}`);
      }
    }
    validMasteryProfiles.push({
      userId: mp.userId,
      updatedAt: mp.updatedAt || new Date().toISOString(),
      concepts,
    });
  }

  const validRevisionPlans = [];
  const seenPlanPairs = new Set();
  for (const rp of revisionPlans) {
    if (!userMap.has(rp.userId) || !assessmentMap.has(rp.assessmentId)) {
      errors.push(
        `RevisionPlan ${rp.id} has broken FK (user=${rp.userId}, assessment=${rp.assessmentId})`
      );
      continue;
    }
    const pairKey = `${rp.userId}::${rp.assessmentId}`;
    if (seenPlanPairs.has(pairKey)) {
      warnings.push(`Duplicate revision plan for (${pairKey}) skipped: id=${rp.id}`);
      continue;
    }
    seenPlanPairs.add(pairKey);
    validRevisionPlans.push(rp);
  }

  const validQuestionPapers = [];
  for (const qp of questionPapers) {
    const owner = userMap.get(qp.ownerUserId);
    if (!owner || owner.role !== "teacher") {
      errors.push(`QuestionPaper ${qp.id} references missing/non-teacher ownerUserId`);
      continue;
    }
    validQuestionPapers.push(qp);
  }

  const validTutorConversations = [];
  for (const tc of tutorConversations) {
    if (!tc.userId || !userMap.has(tc.userId)) {
      errors.push(`TutorConversation references missing userId=${tc.userId}`);
      continue;
    }
    validTutorConversations.push({
      userId: tc.userId,
      updatedAt: tc.updatedAt || new Date().toISOString(),
      messages: Array.isArray(tc.messages) ? tc.messages : [],
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    sourceCounts: {
      users: users.length,
      authCredentials: credentials.length,
      authSessions: sessions.length,
      classrooms: classrooms.length,
      enrollments: enrollments.length,
      assessments: assessments.length,
      assessmentAttempts: attempts.length,
      assessmentResults: results.length,
      masteryProfiles: masteryProfiles.length,
      revisionPlans: revisionPlans.length,
      questionPapers: questionPapers.length,
      tutorConversations: tutorConversations.length,
    },
    proposedDestinationCounts: {
      users: userMap.size,
      auth_credentials: sanitizedCredentials.length,
      auth_sessions: 0,
      classrooms: classroomMap.size,
      enrollments: validEnrollments.length,
      assessments: assessmentMap.size,
      assessment_attempts: validAttempts.length,
      assessment_results: validResults.length,
      mastery_profiles: validMasteryProfiles.length,
      revision_plans: validRevisionPlans.length,
      question_papers: validQuestionPapers.length,
      tutor_conversations: validTutorConversations.length,
    },
    exclusionsAndSanitization: {
      excludedAuthSessionsTotal: sessions.length,
      excludedExpiredOrRevokedSessions: expiredOrRevokedSessions,
      excludedActiveLocalSessionsForFreshLogin: unexpiredLocalSessionsExcluded,
      credentialsWithScrubbedChallengeTokens: scrubbedChallengeFieldsCount,
      syntheticTestUsersDetected: syntheticUsersCount,
      genuineUsersDetected: userMap.size - syntheticUsersCount,
    },
    records: {
      users: Array.from(userMap.values()),
      credentials: sanitizedCredentials,
      classrooms: Array.from(classroomMap.values()),
      enrollments: validEnrollments,
      assessments: Array.from(assessmentMap.values()),
      attempts: validAttempts,
      results: validResults,
      masteryProfiles: validMasteryProfiles,
      revisionPlans: validRevisionPlans,
      questionPapers: validQuestionPapers,
      tutorConversations: validTutorConversations,
    },
  };
}

async function executeImportToNeon(analysis, databaseUrl) {
  const schemaSql = fs.readFileSync(SCHEMA_SQL_PATH, "utf8");
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 4,
    connectionTimeoutMillis: 15_000,
  });

  const client = await pool.connect();
  const inserted = {
    users: 0,
    auth_credentials: 0,
    classrooms: 0,
    enrollments: 0,
    assessments: 0,
    assessment_attempts: 0,
    assessment_results: 0,
    mastery_profiles: 0,
    revision_plans: 0,
    question_papers: 0,
    tutor_conversations: 0,
  };

  try {
    // 1. Apply schema migrations idempotently
    await client.query(schemaSql);

    // 1b. Pre-import discrepancy check: refuse to import if unexpected pre-existing rows exist
    const appTables = [
      "users",
      "auth_credentials",
      "auth_sessions",
      "classrooms",
      "enrollments",
      "assessments",
      "assessment_attempts",
      "assessment_results",
      "mastery_profiles",
      "revision_plans",
      "question_papers",
      "tutor_conversations",
    ];
    const preExistingCounts = {};
    let totalPreExisting = 0;
    for (const tbl of appTables) {
      const pre = await client.query(`SELECT COUNT(*)::int AS cnt FROM ${tbl}`);
      const c = pre.rows[0]?.cnt ?? 0;
      preExistingCounts[tbl] = c;
      totalPreExisting += c;
    }
    if (totalPreExisting > 0 && !process.argv.includes("--allow-idempotent-rerun")) {
      throw new Error(
        `Pre-migration safety abort: destination database already contains ${totalPreExisting} rows (${JSON.stringify(
          preExistingCounts
        )}). Pass --allow-idempotent-rerun only if re-running intentionally.`
      );
    }

    // 2. Execute atomic all-or-nothing import transaction
    await client.query("BEGIN");

    for (const u of analysis.records.users) {
      const normalizedUser = {
        ...u,
        email: u.email.toLowerCase(),
        emailVerified: Boolean(u.emailVerified),
        teacherVerified: Boolean(u.teacherVerified),
        teacherVerificationStatus:
          u.teacherVerificationStatus ||
          (u.role === "teacher" ? "pending" : "not_applicable"),
        shareProgressWithClassrooms: u.shareProgressWithClassrooms ?? true,
      };
      const r = await client.query(
        `INSERT INTO users (
           uid, email, role, email_verified, teacher_verified, share_progress, data, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz, $9::timestamptz)
         ON CONFLICT (uid) DO NOTHING`,
        [
          normalizedUser.uid,
          normalizedUser.email,
          normalizedUser.role,
          normalizedUser.emailVerified,
          normalizedUser.teacherVerified,
          normalizedUser.shareProgressWithClassrooms,
          JSON.stringify(normalizedUser),
          normalizedUser.createdAt,
          normalizedUser.updatedAt,
        ]
      );
      inserted.users += r.rowCount ?? 0;
    }

    for (const c of analysis.records.credentials) {
      const r = await client.query(
        `INSERT INTO auth_credentials (
           uid, email_normalized, password_hash, data, updated_at
         ) VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)
         ON CONFLICT (uid) DO NOTHING`,
        [
          c.uid,
          c.emailNormalized,
          c.passwordHash,
          JSON.stringify(c),
          c.updatedAt,
        ]
      );
      inserted.auth_credentials += r.rowCount ?? 0;
    }

    for (const cls of analysis.records.classrooms) {
      const r = await client.query(
        `INSERT INTO classrooms (
           id, teacher_id, enrollment_code, subject, student_count, created_at, data
         ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [
          cls.id,
          cls.teacherId,
          cls.enrollmentCode,
          cls.subject,
          cls.studentCount ?? 0,
          cls.createdAt,
          JSON.stringify(cls),
        ]
      );
      inserted.classrooms += r.rowCount ?? 0;
    }

    for (const e of analysis.records.enrollments) {
      const r = await client.query(
        `INSERT INTO enrollments (
           classroom_id, student_id, share_assessments, joined_at, data
         ) VALUES ($1, $2, $3, $4::timestamptz, $5::jsonb)
         ON CONFLICT (classroom_id, student_id) DO NOTHING`,
        [
          e.classroomId,
          e.studentId,
          Boolean(e.shareAssessments),
          e.joinedAt,
          JSON.stringify(e),
        ]
      );
      inserted.enrollments += r.rowCount ?? 0;
    }

    // Reconcile classroom student_count accurately against enrolled rows
    await client.query(`
      UPDATE classrooms c
         SET student_count = sub.cnt,
             data = jsonb_set(c.data, '{studentCount}', to_jsonb(sub.cnt), true)
        FROM (
          SELECT c2.id, COUNT(e.student_id)::int AS cnt
            FROM classrooms c2
            LEFT JOIN enrollments e ON e.classroom_id = c2.id
           GROUP BY c2.id
        ) sub
       WHERE c.id = sub.id
    `);

    for (const a of analysis.records.assessments) {
      const r = await client.query(
        `INSERT INTO assessments (
           id, owner_user_id, mode, lifecycle_status, attempt_number,
           completed_result_id, created_at, updated_at, data
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [
          a.id,
          a.ownerUserId,
          a.mode,
          a.lifecycleStatus ?? "ready",
          a.attemptNumber ?? 1,
          a.completedResultId ?? null,
          a.createdAt,
          a.updatedAt ?? a.createdAt,
          JSON.stringify(a),
        ]
      );
      inserted.assessments += r.rowCount ?? 0;
    }

    for (const att of analysis.records.attempts) {
      const r = await client.query(
        `INSERT INTO assessment_attempts (
           id, assessment_id, owner_user_id, attempt_number, status,
           result_id, started_at, updated_at, completed_at, data
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9::timestamptz, $10::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [
          att.id,
          att.assessmentId,
          att.ownerUserId,
          att.attemptNumber ?? 1,
          att.status,
          att.resultId ?? null,
          att.startedAt,
          att.updatedAt,
          att.completedAt ?? null,
          JSON.stringify(att),
        ]
      );
      inserted.assessment_attempts += r.rowCount ?? 0;
    }

    for (const res of analysis.records.results) {
      const r = await client.query(
        `INSERT INTO assessment_results (
           id, owner_user_id, assessment_id, shared_with_classroom,
           is_preview, percentage, submitted_at, data
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::jsonb)
         ON CONFLICT (owner_user_id, assessment_id) DO NOTHING`,
        [
          res.id,
          res.ownerUserId,
          res.assessmentId,
          Boolean(res.sharedWithClassroom),
          Boolean(res.isPreview),
          res.percentage,
          res.submittedAt,
          JSON.stringify(res),
        ]
      );
      inserted.assessment_results += r.rowCount ?? 0;
    }

    for (const mp of analysis.records.masteryProfiles) {
      const r = await client.query(
        `INSERT INTO mastery_profiles (user_id, updated_at, concepts)
         VALUES ($1, $2::timestamptz, $3::jsonb)
         ON CONFLICT (user_id) DO NOTHING`,
        [mp.userId, mp.updatedAt, JSON.stringify(mp.concepts)]
      );
      inserted.mastery_profiles += r.rowCount ?? 0;
    }

    for (const rp of analysis.records.revisionPlans) {
      const r = await client.query(
        `INSERT INTO revision_plans (
           id, user_id, assessment_id, created_at, data
         ) VALUES ($1, $2, $3, $4::timestamptz, $5::jsonb)
         ON CONFLICT (user_id, assessment_id) DO NOTHING`,
        [
          rp.id,
          rp.userId,
          rp.assessmentId,
          rp.createdAt,
          JSON.stringify(rp),
        ]
      );
      inserted.revision_plans += r.rowCount ?? 0;
    }

    for (const qp of analysis.records.questionPapers) {
      const r = await client.query(
        `INSERT INTO question_papers (
           id, owner_user_id, subject, educator_approved,
           created_at, updated_at, data
         ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [
          qp.id,
          qp.ownerUserId,
          qp.subject,
          Boolean(qp.educatorApproved),
          qp.createdAt,
          qp.updatedAt ?? qp.createdAt,
          JSON.stringify(qp),
        ]
      );
      inserted.question_papers += r.rowCount ?? 0;
    }

    for (const tc of analysis.records.tutorConversations) {
      const r = await client.query(
        `INSERT INTO tutor_conversations (user_id, updated_at, messages)
         VALUES ($1, $2::timestamptz, $3::jsonb)
         ON CONFLICT (user_id) DO NOTHING`,
        [tc.userId, tc.updatedAt, JSON.stringify(tc.messages)]
      );
      inserted.tutor_conversations += r.rowCount ?? 0;
    }

    await client.query("COMMIT");

    // 3. Query authoritative post-import counts across destination tables
    const countTables = [
      "users",
      "auth_credentials",
      "auth_sessions",
      "classrooms",
      "enrollments",
      "assessments",
      "assessment_attempts",
      "assessment_results",
      "mastery_profiles",
      "revision_plans",
      "question_papers",
      "tutor_conversations",
    ];
    const destinationRowCounts = {};
    for (const tbl of countTables) {
      const res = await client.query(`SELECT COUNT(*)::int AS cnt FROM ${tbl}`);
      destinationRowCounts[tbl] = res.rows[0]?.cnt ?? 0;
    }

    // 4. Verify post-import referential integrity across foreign-key relationships
    const orphanChecks = await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM auth_credentials ac LEFT JOIN users u ON u.uid = ac.uid WHERE u.uid IS NULL) AS orphan_credentials,
        (SELECT COUNT(*)::int FROM classrooms c LEFT JOIN users u ON u.uid = c.teacher_id WHERE u.uid IS NULL) AS orphan_classrooms,
        (SELECT COUNT(*)::int FROM enrollments e LEFT JOIN classrooms c ON c.id = e.classroom_id LEFT JOIN users u ON u.uid = e.student_id WHERE c.id IS NULL OR u.uid IS NULL) AS orphan_enrollments,
        (SELECT COUNT(*)::int FROM assessments a LEFT JOIN users u ON u.uid = a.owner_user_id WHERE u.uid IS NULL) AS orphan_assessments,
        (SELECT COUNT(*)::int FROM assessment_attempts att LEFT JOIN assessments a ON a.id = att.assessment_id WHERE a.id IS NULL) AS orphan_attempts,
        (SELECT COUNT(*)::int FROM assessment_results ar LEFT JOIN assessments a ON a.id = ar.assessment_id WHERE a.id IS NULL) AS orphan_results,
        (SELECT COUNT(*)::int FROM mastery_profiles mp LEFT JOIN users u ON u.uid = mp.user_id WHERE u.uid IS NULL) AS orphan_mastery,
        (SELECT COUNT(*)::int FROM revision_plans rp LEFT JOIN assessments a ON a.id = rp.assessment_id WHERE a.id IS NULL) AS orphan_plans,
        (SELECT COUNT(*)::int FROM question_papers qp LEFT JOIN users u ON u.uid = qp.owner_user_id WHERE u.uid IS NULL) AS orphan_papers
    `);
    const fkSummary = orphanChecks.rows[0] ?? {};
    const totalOrphans = Object.values(fkSummary).reduce((acc, v) => acc + Number(v || 0), 0);

    return {
      inserted,
      destinationRowCounts,
      referentialIntegrityVerified: totalOrphans === 0,
      orphanCounts: fkSummary,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

async function main() {
  loadEnvLocalIfPresent();
  const args = new Set(process.argv.slice(2));
  const isExecute = args.has("--execute");
  const isConfirmed = args.has("--confirm-production-import");

  if (!fs.existsSync(SOURCE_DB_PATH)) {
    console.error(
      JSON.stringify(
        { error: `Source database file not found at ${SOURCE_DB_PATH}` },
        null,
        2
      )
    );
    process.exit(1);
  }

  const rawBuffer = fs.readFileSync(SOURCE_DB_PATH);
  const sourceSha256 = computeSha256(rawBuffer);
  const backupInfo = ensurePreMigrationBackup(rawBuffer, sourceSha256);
  const parsed = JSON.parse(rawBuffer.toString("utf8"));
  const analysis = analyzeAndValidateLocalDb(parsed);

  const report = {
    mode: isExecute ? "execute" : "dry-run",
    timestamp: new Date().toISOString(),
    sourceFile: path.relative(ROOT_DIR, SOURCE_DB_PATH).replace(/\\/g, "/"),
    sourceBytes: rawBuffer.byteLength,
    sourceSha256,
    backup: backupInfo,
    validationPassed: analysis.valid,
    validationErrors: analysis.errors,
    validationWarnings: analysis.warnings,
    sourceCounts: analysis.sourceCounts,
    proposedDestinationCounts: analysis.proposedDestinationCounts,
    exclusionsAndSanitization: analysis.exclusionsAndSanitization,
    databaseUrlConfigured: Boolean(process.env.DATABASE_URL?.trim()),
  };

  if (!analysis.valid) {
    console.error(JSON.stringify(report, null, 2));
    process.exit(1);
  }

  if (!isExecute) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (!isConfirmed) {
    console.error(
      JSON.stringify(
        {
          error:
            "Production import blocked: --execute requires --confirm-production-import after explicit user approval of the dry-run report.",
        },
        null,
        2
      )
    );
    process.exit(2);
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error(
      JSON.stringify(
        {
          error:
            "DATABASE_URL is not configured in .env.local or environment variables.",
        },
        null,
        2
      )
    );
    process.exit(3);
  }

  const executionSummary = await executeImportToNeon(analysis, databaseUrl);
  console.log(
    JSON.stringify(
      {
        ...report,
        importResult: executionSummary,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(
    JSON.stringify(
      {
        error: err instanceof Error ? err.message : "Migration script failed.",
      },
      null,
      2
    )
  );
  process.exit(1);
});
