import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CLOUD_CONFIG, DB_CONFIG } from "@/config";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { logger } from "@/lib/logger";
import type {
  Assessment,
  AssessmentLifecycleStatus,
  AssessmentResult,
  Classroom,
  ConceptMasteryRecord,
  Enrollment,
  RecommendedAction,
  RevisionActivity,
  TutorChatMessage,
  UserProfile,
} from "@/lib/schemas";

/**
 * Multi-Collection Persistent Database Adapter for UniTest 2.0.
 *
 * Collections modeled explicitly across both Cloud Firestore and Local Dev Store:
 *  1. users
 *  2. authCredentials (server auth provider only; never exposed to clients)
 *  3. authSessions
 *  4. classrooms
 *  5. enrollments
 *  6. assessments
 *  7. assessmentAttempts
 *  8. assessmentResults
 *  9. masteryProfiles
 * 10. revisionPlans
 * 11. questionPapers
 * 12. tutorConversations
 *
 * Production Safety Guarantee:
 * On Cloud Run (`NODE_ENV === "production"`), refuses ephemeral local file storage
 * unless `ALLOW_EPHEMERAL_LOCAL_DB=true` is explicitly set for local build tests,
 * preventing silent data loss across container restarts.
 */

export class DatabaseConfigError extends Error {
  public readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = "DatabaseConfigError";
  }
}

export class EvaluationAlreadySavedError extends Error {
  constructor(public readonly result: AssessmentResult) {
    super("This assessment attempt has already been completed.");
  }
}

export interface StoredAuthCredential {
  uid: string;
  emailNormalized: string;
  passwordHash: string;
  verificationCodeHash?: string | null;
  verificationTokenHash?: string | null;
  verificationCodeExpiresAt?: string | null;
  verificationAttempts?: number;
  lastVerificationSentAt?: string | null;
  resetTokenHash?: string | null;
  resetTokenExpiresAt?: string | null;
  lastResetSentAt?: string | null;
  updatedAt: string;
}

export interface FailedCredentialEmail {
  uid: string;
  type: "verification" | "reset";
  tokenHash: string;
}

export function credentialAfterFailedEmail(credential: StoredAuthCredential, failure: FailedCredentialEmail) {
  const updatedAt = new Date().toISOString();
  if (failure.type === "verification" && credential.verificationTokenHash === failure.tokenHash) {
    return { ...credential, lastVerificationSentAt: null, updatedAt };
  }
  if (failure.type === "reset" && credential.resetTokenHash === failure.tokenHash) {
    return { ...credential, resetTokenHash: null, resetTokenExpiresAt: null, lastResetSentAt: null, updatedAt };
  }
  return null;
}

export interface StoredAuthSession {
  sid: string;
  uid: string;
  provider: "server" | "firebase";
  firebaseSessionCookie?: string;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string | null;
}

export interface AssessmentAttemptRecord {
  id: string;
  assessmentId: string;
  ownerUserId: string;
  attemptNumber: number;
  status: AssessmentLifecycleStatus;
  startedAt: string;
  updatedAt: string;
  completedAt?: string | null;
  resultId?: string | null;
  lastError?: string | null;
}

export interface StoredRevisionPlan {
  id: string;
  userId: string;
  assessmentId: string;
  assessmentTitle: string;
  subject: string;
  overallDecision: RecommendedAction;
  rationale: string;
  activities: RevisionActivity[];
  createdAt: string;
}

export type ConsumeEmailVerificationResult =
  | { outcome: "verified"; user: UserProfile }
  | { outcome: "already_verified"; user: UserProfile }
  | { outcome: "not_found" }
  | { outcome: "expired" }
  | { outcome: "locked"; exhaustedNow?: boolean }
  | { outcome: "invalid_code"; exhaustedNow?: boolean };

export type IssueResendVerificationResult =
  | { outcome: "sent"; user: UserProfile }
  | { outcome: "already_verified"; user: UserProfile }
  | { outcome: "not_found" }
  | { outcome: "cooldown"; retryAfterSeconds: number };

export type IssuePasswordResetResult =
  | { outcome: "issued"; user: UserProfile }
  | { outcome: "not_found" }
  | { outcome: "cooldown" };

export type ConsumePasswordResetResult =
  | { outcome: "reset"; user: UserProfile }
  | { outcome: "invalid" };

export interface WorkspaceDeletionSummary {
  deletedAssessments: number;
  deletedResults: number;
  deletedPapers: number;
}

export interface RateLimitConsumptionResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

function timingSafeHexEquals(hexA: string, hexB: string): boolean {
  if (hexA.length !== hexB.length) return false;
  return crypto.timingSafeEqual(Buffer.from(hexA, "utf8"), Buffer.from(hexB, "utf8"));
}

export interface DatabaseAdapter {
  readonly providerName: "postgres" | "firestore" | "local";

  // Users & Auth
  getUserById(uid: string): Promise<UserProfile | null>;
  getUserByEmail(email: string): Promise<UserProfile | null>;
  saveUser(user: UserProfile): Promise<void>;

  getCredentialByEmail(email: string): Promise<StoredAuthCredential | null>;
  getCredentialByUid(uid: string): Promise<StoredAuthCredential | null>;
  saveCredential(cred: StoredAuthCredential): Promise<void>;
  clearFailedCredentialEmail(failure: FailedCredentialEmail): Promise<void>;

  getSession(sid: string): Promise<StoredAuthSession | null>;
  saveSession(session: StoredAuthSession): Promise<void>;
  revokeSession(sid: string): Promise<void>;
  revokeAllUserSessions(uid: string): Promise<void>;

  createUserWithCredentialAndSession(params: {
    user: UserProfile;
    credential?: StoredAuthCredential;
    session: StoredAuthSession;
  }): Promise<void>;

  consumeEmailVerificationAtomic(params: {
    uid?: string;
    email?: string;
    codeHash?: string;
    tokenHash?: string;
    maxAttempts: number;
  }): Promise<ConsumeEmailVerificationResult>;

  issueResendVerificationAtomic(params: {
    uid: string;
    cooldownSeconds: number;
    codeHash: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<IssueResendVerificationResult>;

  issuePasswordResetAtomic(params: {
    email: string;
    cooldownSeconds: number;
    resetTokenHash: string;
    expiresAt: string;
  }): Promise<IssuePasswordResetResult>;

  consumePasswordResetAtomic(params: {
    email: string;
    tokenHash: string;
    newPasswordHash: string;
  }): Promise<ConsumePasswordResetResult>;

  rotatePasswordAndRevokeSessionsAtomic(params: {
    uid: string;
    newPasswordHash: string;
    newSession: StoredAuthSession;
  }): Promise<void>;

  // Classrooms & Enrollments
  createClassroom(classroom: Classroom): Promise<void>;
  getClassroomById(classroomId: string): Promise<Classroom | null>;
  getClassroomByCode(enrollmentCode: string): Promise<Classroom | null>;
  listTeacherClassrooms(teacherId: string): Promise<Classroom[]>;

  createEnrollment(enrollment: Enrollment): Promise<void>;
  removeEnrollment(classroomId: string, studentId: string): Promise<boolean>;
  listStudentEnrollments(studentId: string): Promise<Enrollment[]>;
  listClassroomEnrollments(classroomId: string): Promise<Enrollment[]>;
  getEnrollment(
    classroomId: string,
    studentId: string
  ): Promise<Enrollment | null>;

  // Assessments, Attempts, Results, Mastery, Revision Plans, Question Papers, Tutor
  saveStudentAssessment(ownerUserId: string, assessment: Assessment): Promise<void>;
  getStudentAssessment(
    ownerUserId: string,
    assessmentId: string
  ): Promise<Assessment | null>;
  listStudentAssessments(ownerUserId: string): Promise<Assessment[]>;
  updateStudentAssessmentLifecycle(
    ownerUserId: string,
    assessmentId: string,
    status: AssessmentLifecycleStatus,
    extra?: Partial<Assessment>
  ): Promise<Assessment | null>;

  saveAttempt(attempt: AssessmentAttemptRecord): Promise<void>;
  getAttemptByAssessment(
    ownerUserId: string,
    assessmentId: string
  ): Promise<AssessmentAttemptRecord | null>;

  saveCompletedEvaluation(params: {
    ownerUserId: string;
    assessment: Assessment;
    result: AssessmentResult;
    masteryProfile: ConceptMasteryRecord[];
    revisionPlan: StoredRevisionPlan;
  }): Promise<void>;
  listStudentResults(ownerUserId: string): Promise<AssessmentResult[]>;
  findResultByAssessmentId(
    ownerUserId: string,
    assessmentId: string
  ): Promise<AssessmentResult | null>;

  getMasteryProfile(userId: string): Promise<ConceptMasteryRecord[]>;
  saveMasteryProfile(
    userId: string,
    concepts: ConceptMasteryRecord[]
  ): Promise<void>;

  listRevisionPlans(userId: string): Promise<StoredRevisionPlan[]>;

  saveQuestionPaper(teacherId: string, paper: Assessment): Promise<void>;
  listQuestionPapers(teacherId: string): Promise<Assessment[]>;
  getQuestionPaper(
    teacherId: string,
    paperId: string
  ): Promise<Assessment | null>;

  getTutorConversation(userId: string): Promise<TutorChatMessage[]>;
  saveTutorConversation(
    userId: string,
    messages: TutorChatMessage[]
  ): Promise<void>;

  // Scoped Workspace Deletion, Distributed Rate Limiting & Evaluation Locks
  clearUserWorkspaceData(uid: string): Promise<WorkspaceDeletionSummary>;
  consumeRateLimit(params: {
    bucketKey: string;
    limit: number;
    windowSeconds?: number;
  }): Promise<RateLimitConsumptionResult>;
  acquireEvaluationLock(params: {
    ownerUserId: string;
    assessmentId: string;
    ttlSeconds?: number;
    lockedAt?: string;
  }): Promise<boolean>;
  releaseEvaluationLock(params: {
    ownerUserId: string;
    assessmentId: string;
    lockedAt?: string;
  }): Promise<void>;
}

interface LocalDbSchema {
  users: Record<string, UserProfile>;
  authCredentials: Record<string, StoredAuthCredential>;
  authSessions: Record<string, StoredAuthSession>;
  classrooms: Record<string, Classroom>;
  enrollments: Record<string, Enrollment>;
  assessments: Record<string, Assessment>;
  assessmentAttempts: Record<string, AssessmentAttemptRecord>;
  assessmentResults: Record<string, AssessmentResult>;
  masteryProfiles: Record<string, { userId: string; updatedAt: string; concepts: ConceptMasteryRecord[] }>;
  revisionPlans: Record<string, StoredRevisionPlan>;
  questionPapers: Record<string, Assessment>;
  tutorConversations: Record<string, { userId: string; updatedAt: string; messages: TutorChatMessage[] }>;
}

function createEmptyLocalDb(): LocalDbSchema {
  return {
    users: {},
    authCredentials: {},
    authSessions: {},
    classrooms: {},
    enrollments: {},
    assessments: {},
    assessmentAttempts: {},
    assessmentResults: {},
    masteryProfiles: {},
    revisionPlans: {},
    questionPapers: {},
    tutorConversations: {},
  };
}

class LocalFileDatabaseAdapter implements DatabaseAdapter {
  public readonly providerName = "local" as const;
  private cache: LocalDbSchema | null = null;
  private emailToUid = new Map<string, string>();
  private persistScheduled = false;
  private persistChain: Promise<void> = Promise.resolve();
  private disposed = false;

  private resolveFilePath(): string {
    return path.resolve(process.cwd(), DB_CONFIG.localDbPath);
  }

  private rebuildIndexes(db: LocalDbSchema): void {
    this.emailToUid.clear();
    for (const u of Object.values(db.users)) {
      this.emailToUid.set(u.email.trim().toLowerCase(), u.uid);
    }
    for (const c of Object.values(db.authCredentials)) {
      this.emailToUid.set(c.emailNormalized, c.uid);
    }
  }

  private readDb(): LocalDbSchema {
    if (this.cache) return this.cache;
    const filePath = this.resolveFilePath();
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, "utf8");
        this.cache = { ...createEmptyLocalDb(), ...JSON.parse(raw) };
        this.rebuildIndexes(this.cache!);
        return this.cache!;
      }
    } catch (err) {
      logger.warn("db.local.read_reset", {
        errorMessage: err instanceof Error ? err.message : "Corrupt local DB",
      });
    }
    this.cache = createEmptyLocalDb();
    this.rebuildIndexes(this.cache);
    return this.cache;
  }

  private writeDb(data: LocalDbSchema): void {
    this.cache = data;
    if (this.persistScheduled || this.disposed) return;
    this.persistScheduled = true;
    const targetPath = this.resolveFilePath();

    this.persistChain = this.persistChain
      .then(async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        this.persistScheduled = false;
        if (this.disposed || !this.cache) return;

        const payload = JSON.stringify(this.cache);
        const dir = path.dirname(targetPath);
        await fs.promises.mkdir(dir, { recursive: true });
        const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(tmpPath, payload, "utf8");
        await fs.promises.rename(tmpPath, targetPath);
      })
      .catch((err) => {
        this.persistScheduled = false;
        logger.warn("db.local.persist_error", {
          errorMessage: err instanceof Error ? err.message : "Disk flush error",
        });
      });
  }

  public async flushPendingWrites(): Promise<void> {
    await this.persistChain;
  }

  public dispose(): void {
    this.disposed = true;
  }

  async getUserById(uid: string): Promise<UserProfile | null> {
    return this.readDb().users[uid] ?? null;
  }

  async getUserByEmail(email: string): Promise<UserProfile | null> {
    const db = this.readDb();
    const norm = email.trim().toLowerCase();
    const indexedUid = this.emailToUid.get(norm);
    if (indexedUid && db.users[indexedUid]) {
      return db.users[indexedUid]!;
    }
    return (
      Object.values(db.users).find((u) => u.email.toLowerCase() === norm) ?? null
    );
  }

  async saveUser(user: UserProfile): Promise<void> {
    const db = this.readDb();
    const norm = user.email.trim().toLowerCase();
    db.users[user.uid] = { ...user, email: norm };
    this.emailToUid.set(norm, user.uid);
    this.writeDb(db);
  }

  async getCredentialByEmail(email: string): Promise<StoredAuthCredential | null> {
    const db = this.readDb();
    const norm = email.trim().toLowerCase();
    const indexedUid = this.emailToUid.get(norm);
    if (indexedUid && db.authCredentials[indexedUid]) {
      return db.authCredentials[indexedUid]!;
    }
    return (
      Object.values(db.authCredentials).find(
        (c) => c.emailNormalized === norm
      ) ?? null
    );
  }

  async getCredentialByUid(uid: string): Promise<StoredAuthCredential | null> {
    return this.readDb().authCredentials[uid] ?? null;
  }

  async saveCredential(cred: StoredAuthCredential): Promise<void> {
    const db = this.readDb();
    db.authCredentials[cred.uid] = cred;
    this.emailToUid.set(cred.emailNormalized, cred.uid);
    this.writeDb(db);
  }

  async clearFailedCredentialEmail(failure: FailedCredentialEmail): Promise<void> {
    const db = this.readDb();
    const credential = db.authCredentials[failure.uid];
    const updated = credential && credentialAfterFailedEmail(credential, failure);
    if (updated) {
      db.authCredentials[failure.uid] = updated;
      this.writeDb(db);
    }
  }

  async getSession(sid: string): Promise<StoredAuthSession | null> {
    return this.readDb().authSessions[sid] ?? null;
  }

  async saveSession(session: StoredAuthSession): Promise<void> {
    const db = this.readDb();
    db.authSessions[session.sid] = session;
    this.writeDb(db);
  }

  async revokeSession(sid: string): Promise<void> {
    const db = this.readDb();
    const existing = db.authSessions[sid];
    if (existing) {
      db.authSessions[sid] = { ...existing, revokedAt: new Date().toISOString() };
      this.writeDb(db);
    }
  }

  async revokeAllUserSessions(uid: string): Promise<void> {
    const db = this.readDb();
    const now = new Date().toISOString();
    for (const s of Object.values(db.authSessions)) {
      if (s.uid === uid && !s.revokedAt) {
        db.authSessions[s.sid] = { ...s, revokedAt: now };
      }
    }
    this.writeDb(db);
  }

  async createClassroom(classroom: Classroom): Promise<void> {
    const db = this.readDb();
    db.classrooms[classroom.id] = classroom;
    this.writeDb(db);
  }

  async getClassroomById(classroomId: string): Promise<Classroom | null> {
    return this.readDb().classrooms[classroomId] ?? null;
  }

  async getClassroomByCode(enrollmentCode: string): Promise<Classroom | null> {
    const code = enrollmentCode.trim().toUpperCase();
    return (
      Object.values(this.readDb().classrooms).find(
        (c) => c.enrollmentCode.toUpperCase() === code
      ) ?? null
    );
  }

  async listTeacherClassrooms(teacherId: string): Promise<Classroom[]> {
    return Object.values(this.readDb().classrooms)
      .filter((c) => c.teacherId === teacherId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createEnrollment(enrollment: Enrollment): Promise<void> {
    const db = this.readDb();
    const key = `${enrollment.classroomId}::${enrollment.studentId}`;
    const isNew = !db.enrollments[key];
    db.enrollments[key] = enrollment;
    const cls = db.classrooms[enrollment.classroomId];
    if (cls && isNew) {
      db.classrooms[cls.id] = { ...cls, studentCount: cls.studentCount + 1 };
    }
    this.writeDb(db);
  }

  async removeEnrollment(
    classroomId: string,
    studentId: string
  ): Promise<boolean> {
    const db = this.readDb();
    const key = `${classroomId}::${studentId}`;
    if (!db.enrollments[key]) return false;
    delete db.enrollments[key];
    const cls = db.classrooms[classroomId];
    if (cls) {
      db.classrooms[classroomId] = {
        ...cls,
        studentCount: Math.max(0, cls.studentCount - 1),
      };
    }
    this.writeDb(db);
    return true;
  }

  async listStudentEnrollments(studentId: string): Promise<Enrollment[]> {
    return Object.values(this.readDb().enrollments)
      .filter((e) => e.studentId === studentId)
      .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt));
  }

  async listClassroomEnrollments(classroomId: string): Promise<Enrollment[]> {
    return Object.values(this.readDb().enrollments)
      .filter((e) => e.classroomId === classroomId)
      .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt));
  }

  async getEnrollment(
    classroomId: string,
    studentId: string
  ): Promise<Enrollment | null> {
    return this.readDb().enrollments[`${classroomId}::${studentId}`] ?? null;
  }

  async saveStudentAssessment(
    ownerUserId: string,
    assessment: Assessment
  ): Promise<void> {
    const db = this.readDb();
    db.assessments[assessment.id] = {
      ...assessment,
      ownerUserId,
      updatedAt: new Date().toISOString(),
    };
    this.writeDb(db);
  }

  async getStudentAssessment(
    ownerUserId: string,
    assessmentId: string
  ): Promise<Assessment | null> {
    const item = this.readDb().assessments[assessmentId];
    if (!item || item.ownerUserId !== ownerUserId) return null;
    return item;
  }

  async listStudentAssessments(ownerUserId: string): Promise<Assessment[]> {
    return Object.values(this.readDb().assessments)
      .filter((a) => a.ownerUserId === ownerUserId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async updateStudentAssessmentLifecycle(
    ownerUserId: string,
    assessmentId: string,
    status: AssessmentLifecycleStatus,
    extra?: Partial<Assessment>
  ): Promise<Assessment | null> {
    const db = this.readDb();
    const item = db.assessments[assessmentId];
    if (!item || item.ownerUserId !== ownerUserId) return null;
    const updated: Assessment = {
      ...item,
      ...extra,
      lifecycleStatus: status,
      updatedAt: new Date().toISOString(),
    };
    db.assessments[assessmentId] = updated;
    this.writeDb(db);
    return updated;
  }

  async saveAttempt(attempt: AssessmentAttemptRecord): Promise<void> {
    const db = this.readDb();
    db.assessmentAttempts[attempt.id] = attempt;
    this.writeDb(db);
  }

  async getAttemptByAssessment(
    ownerUserId: string,
    assessmentId: string
  ): Promise<AssessmentAttemptRecord | null> {
    return (
      Object.values(this.readDb().assessmentAttempts).find(
        (a) => a.ownerUserId === ownerUserId && a.assessmentId === assessmentId
      ) ?? null
    );
  }

  async saveCompletedEvaluation(params: {
    ownerUserId: string;
    assessment: Assessment;
    result: AssessmentResult;
    masteryProfile: ConceptMasteryRecord[];
    revisionPlan: StoredRevisionPlan;
  }): Promise<void> {
    const db = this.readDb();
    const now = new Date().toISOString();

    db.assessments[params.assessment.id] = {
      ...params.assessment,
      ownerUserId: params.ownerUserId,
      lifecycleStatus: "completed",
      completedResultId: params.result.id,
      lastEvaluationError: null,
      updatedAt: now,
    };

    db.assessmentAttempts[`attempt_${params.assessment.id}`] = {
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

    db.assessmentResults[params.result.id] = {
      ...params.result,
      ownerUserId: params.ownerUserId,
    };

    db.masteryProfiles[params.ownerUserId] = {
      userId: params.ownerUserId,
      updatedAt: now,
      concepts: params.masteryProfile,
    };

    db.revisionPlans[params.revisionPlan.id] = params.revisionPlan;
    this.writeDb(db);
  }

  async listStudentResults(ownerUserId: string): Promise<AssessmentResult[]> {
    return Object.values(this.readDb().assessmentResults)
      .filter((r) => r.ownerUserId === ownerUserId)
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  }

  async findResultByAssessmentId(
    ownerUserId: string,
    assessmentId: string
  ): Promise<AssessmentResult | null> {
    return (
      Object.values(this.readDb().assessmentResults).find(
        (r) => r.ownerUserId === ownerUserId && r.assessmentId === assessmentId
      ) ?? null
    );
  }

  async getMasteryProfile(userId: string): Promise<ConceptMasteryRecord[]> {
    return this.readDb().masteryProfiles[userId]?.concepts ?? [];
  }

  async saveMasteryProfile(
    userId: string,
    concepts: ConceptMasteryRecord[]
  ): Promise<void> {
    const db = this.readDb();
    db.masteryProfiles[userId] = {
      userId,
      updatedAt: new Date().toISOString(),
      concepts,
    };
    this.writeDb(db);
  }

  async listRevisionPlans(userId: string): Promise<StoredRevisionPlan[]> {
    return Object.values(this.readDb().revisionPlans)
      .filter((p) => p.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async saveQuestionPaper(teacherId: string, paper: Assessment): Promise<void> {
    const db = this.readDb();
    db.questionPapers[paper.id] = {
      ...paper,
      ownerUserId: teacherId,
      updatedAt: new Date().toISOString(),
    };
    this.writeDb(db);
  }

  async listQuestionPapers(teacherId: string): Promise<Assessment[]> {
    return Object.values(this.readDb().questionPapers)
      .filter((p) => p.ownerUserId === teacherId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getQuestionPaper(
    teacherId: string,
    paperId: string
  ): Promise<Assessment | null> {
    const paper = this.readDb().questionPapers[paperId];
    if (!paper || paper.ownerUserId !== teacherId) return null;
    return paper;
  }

  async getTutorConversation(userId: string): Promise<TutorChatMessage[]> {
    return this.readDb().tutorConversations[userId]?.messages ?? [];
  }

  async saveTutorConversation(
    userId: string,
    messages: TutorChatMessage[]
  ): Promise<void> {
    const db = this.readDb();
    db.tutorConversations[userId] = {
      userId,
      updatedAt: new Date().toISOString(),
      messages: messages.slice(-50),
    };
    this.writeDb(db);
  }

  private localMutex: Promise<void> = Promise.resolve();
  private localRateBuckets = new Map<string, { count: number; expiresAt: number }>();
  private localEvalLocks = new Map<string, { expiresAt: number; lockedAt?: string }>();

  private async runSerialized<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.localMutex.then(() => fn());
    this.localMutex = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async createUserWithCredentialAndSession(params: {
    user: UserProfile;
    credential?: StoredAuthCredential;
    session: StoredAuthSession;
  }): Promise<void> {
    await this.runSerialized(() => {
      const db = this.readDb();
      const norm = params.user.email.trim().toLowerCase();
      const existingUid = this.emailToUid.get(norm);
      if (existingUid && db.users[existingUid]) {
        const err = new Error(
          "An account with this email address already exists. Please sign in instead."
        );
        err.name = "PostgresUniqueViolationError";
        throw err;
      }
      db.users[params.user.uid] = { ...params.user, email: norm };
      this.emailToUid.set(norm, params.user.uid);
      if (params.credential) {
        db.authCredentials[params.credential.uid] = {
          ...params.credential,
          emailNormalized: norm,
        };
      }
      db.authSessions[params.session.sid] = params.session;
      this.writeDb(db);
    });
  }

  async consumeEmailVerificationAtomic(params: {
    uid?: string;
    email?: string;
    codeHash?: string;
    tokenHash?: string;
    maxAttempts: number;
  }): Promise<ConsumeEmailVerificationResult> {
    return this.runSerialized(async () => {
      const db = this.readDb();
      const user = params.uid
        ? db.users[params.uid] ?? null
        : await this.getUserByEmail(params.email ?? "");
      if (!user) return { outcome: "not_found" };
      if (user.emailVerified) return { outcome: "already_verified", user };

      const cred = db.authCredentials[user.uid];
      if (!cred) return { outcome: "not_found" };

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
        db.authCredentials[user.uid] = {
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
        this.writeDb(db);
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
      db.users[user.uid] = updatedUser;
      db.authCredentials[user.uid] = {
        ...cred,
        verificationCodeHash: null,
        verificationTokenHash: null,
        verificationCodeExpiresAt: null,
        verificationAttempts: 0,
        updatedAt: now,
      };
      this.writeDb(db);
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
    return this.runSerialized(() => {
      const db = this.readDb();
      const user = db.users[params.uid];
      if (!user) return { outcome: "not_found" };
      if (user.emailVerified) return { outcome: "already_verified", user };

      const cred = db.authCredentials[params.uid];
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
      db.authCredentials[params.uid] = {
        ...cred,
        verificationCodeHash: params.codeHash,
        verificationTokenHash: params.tokenHash,
        verificationCodeExpiresAt: params.expiresAt,
        verificationAttempts: 0,
        lastVerificationSentAt: now,
        updatedAt: now,
      };
      this.writeDb(db);
      return { outcome: "sent", user };
    });
  }

  async issuePasswordResetAtomic(params: {
    email: string;
    cooldownSeconds: number;
    resetTokenHash: string;
    expiresAt: string;
  }): Promise<IssuePasswordResetResult> {
    return this.runSerialized(async () => {
      const db = this.readDb();
      const user = await this.getUserByEmail(params.email);
      if (!user) return { outcome: "not_found" };

      const cred = db.authCredentials[user.uid];
      if (!cred) return { outcome: "not_found" };

      const cooldownMs = params.cooldownSeconds * 1000;
      if (cred.lastResetSentAt) {
        const elapsed = Date.now() - new Date(cred.lastResetSentAt).getTime();
        if (elapsed < cooldownMs) {
          return { outcome: "cooldown" };
        }
      }

      const now = new Date().toISOString();
      db.authCredentials[user.uid] = {
        ...cred,
        resetTokenHash: params.resetTokenHash,
        resetTokenExpiresAt: params.expiresAt,
        lastResetSentAt: now,
        updatedAt: now,
      };
      this.writeDb(db);
      return { outcome: "issued", user };
    });
  }

  async consumePasswordResetAtomic(params: {
    email: string;
    tokenHash: string;
    newPasswordHash: string;
  }): Promise<ConsumePasswordResetResult> {
    return this.runSerialized(async () => {
      const db = this.readDb();
      const user = await this.getUserByEmail(params.email);
      if (!user) return { outcome: "invalid" };

      const cred = db.authCredentials[user.uid];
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
      db.authCredentials[user.uid] = {
        ...cred,
        passwordHash: params.newPasswordHash,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        updatedAt: now,
      };
      for (const s of Object.values(db.authSessions)) {
        if (s.uid === user.uid && !s.revokedAt) {
          db.authSessions[s.sid] = { ...s, revokedAt: now };
        }
      }
      this.writeDb(db);
      return { outcome: "reset", user };
    });
  }

  async rotatePasswordAndRevokeSessionsAtomic(params: {
    uid: string;
    newPasswordHash: string;
    newSession: StoredAuthSession;
  }): Promise<void> {
    await this.runSerialized(() => {
      const db = this.readDb();
      const cred = db.authCredentials[params.uid];
      if (!cred) throw new Error("Credential record missing.");

      const now = new Date().toISOString();
      db.authCredentials[params.uid] = {
        ...cred,
        passwordHash: params.newPasswordHash,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        updatedAt: now,
      };
      for (const s of Object.values(db.authSessions)) {
        if (s.uid === params.uid && !s.revokedAt) {
          db.authSessions[s.sid] = { ...s, revokedAt: now };
        }
      }
      db.authSessions[params.newSession.sid] = params.newSession;
      this.writeDb(db);
    });
  }

  async clearUserWorkspaceData(uid: string): Promise<WorkspaceDeletionSummary> {
    return this.runSerialized(() => {
      const db = this.readDb();
      let deletedAssessments = 0;
      let deletedResults = 0;
      let deletedPapers = 0;

      for (const [id, r] of Object.entries(db.assessmentResults)) {
        if (r.ownerUserId === uid) {
          delete db.assessmentResults[id];
          deletedResults++;
        }
      }
      for (const [id, att] of Object.entries(db.assessmentAttempts)) {
        if (att.ownerUserId === uid) {
          delete db.assessmentAttempts[id];
        }
      }
      for (const [id, a] of Object.entries(db.assessments)) {
        if (a.ownerUserId === uid) {
          delete db.assessments[id];
          deletedAssessments++;
        }
      }
      for (const [id, plan] of Object.entries(db.revisionPlans)) {
        if (plan.userId === uid) {
          delete db.revisionPlans[id];
        }
      }
      delete db.masteryProfiles[uid];
      delete db.tutorConversations[uid];
      for (const [id, paper] of Object.entries(db.questionPapers)) {
        if (paper.ownerUserId === uid) {
          delete db.questionPapers[id];
          deletedPapers++;
        }
      }
      for (const k of this.localEvalLocks.keys()) {
        if (k.startsWith(`${uid}::`)) {
          this.localEvalLocks.delete(k);
        }
      }

      this.writeDb(db);
      return { deletedAssessments, deletedResults, deletedPapers };
    });
  }

  async consumeRateLimit(params: {
    bucketKey: string;
    limit: number;
    windowSeconds?: number;
  }): Promise<RateLimitConsumptionResult> {
    const windowSec = params.windowSeconds ?? 60;
    const nowMs = Date.now();
    const windowMs = windowSec * 1000;
    const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
    const key = `${params.bucketKey}::${windowStartMs}`;
    const expiresAt = windowStartMs + windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((expiresAt - nowMs) / 1000));

    const existing = this.localRateBuckets.get(key);
    const nextCount = (existing?.count ?? 0) + 1;
    this.localRateBuckets.set(key, { count: nextCount, expiresAt });

    if (this.localRateBuckets.size > 2000) {
      for (const [k, entry] of this.localRateBuckets.entries()) {
        if (entry.expiresAt <= nowMs) this.localRateBuckets.delete(k);
      }
    }

    if (nextCount > params.limit) {
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }
    return {
      allowed: true,
      remaining: Math.max(0, params.limit - nextCount),
      retryAfterSeconds: 0,
    };
  }

  async acquireEvaluationLock(params: {
    ownerUserId: string;
    assessmentId: string;
    ttlSeconds?: number;
    lockedAt?: string;
  }): Promise<boolean> {
    const ttl = params.ttlSeconds ?? 180;
    const key = `${params.ownerUserId}::${params.assessmentId}`;
    const now = Date.now();
    const existing = this.localEvalLocks.get(key);
    if (existing && existing.expiresAt > now) {
      return false;
    }
    this.localEvalLocks.set(key, { expiresAt: now + ttl * 1000, lockedAt: params.lockedAt });
    return true;
  }

  async releaseEvaluationLock(params: {
    ownerUserId: string;
    assessmentId: string;
    lockedAt?: string;
  }): Promise<void> {
    const key = `${params.ownerUserId}::${params.assessmentId}`;
    if (!params.lockedAt || this.localEvalLocks.get(key)?.lockedAt === params.lockedAt) {
      this.localEvalLocks.delete(key);
    }
  }
}

class FirestoreDatabaseAdapter implements DatabaseAdapter {
  public readonly providerName = "firestore" as const;
  private clientPromise: Promise<import("@google-cloud/firestore").Firestore> | null =
    null;
  private userCache = new Map<string, { value: UserProfile; expiresAt: number }>();
  private sessionCache = new Map<
    string,
    { value: StoredAuthSession; expiresAt: number }
  >();
  private static readonly CACHE_TTL_MS = 15_000;

  private colName(base: string): string {
    return `${CLOUD_CONFIG.firestoreCollectionPrefix}_${base}`;
  }

  private async db(): Promise<import("@google-cloud/firestore").Firestore> {
    if (!this.clientPromise) {
      this.clientPromise = (async () => {
        const { Firestore } = await import("@google-cloud/firestore");
        const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
        const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
        return new Firestore({
          ...(CLOUD_CONFIG.googleCloudProject
            ? { projectId: CLOUD_CONFIG.googleCloudProject }
            : {}),
          ...(clientEmail && privateKey
            ? { credentials: { client_email: clientEmail, private_key: privateKey } }
            : {}),
          ignoreUndefinedProperties: true,
        });
      })();
    }
    return this.clientPromise;
  }

  async getUserById(uid: string): Promise<UserProfile | null> {
    const hit = this.userCache.get(uid);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.value;
    }
    const snap = await (await this.db())
      .collection(this.colName("users"))
      .doc(uid)
      .get();
    if (!snap.exists) {
      this.userCache.delete(uid);
      return null;
    }
    const user = snap.data() as UserProfile;
    this.userCache.set(uid, {
      value: user,
      expiresAt: Date.now() + FirestoreDatabaseAdapter.CACHE_TTL_MS,
    });
    return user;
  }

  async getUserByEmail(email: string): Promise<UserProfile | null> {
    const norm = email.trim().toLowerCase();
    const qs = await (await this.db())
      .collection(this.colName("users"))
      .where("email", "==", norm)
      .limit(1)
      .get();
    if (qs.empty) return null;
    const user = qs.docs[0]!.data() as UserProfile;
    this.userCache.set(user.uid, {
      value: user,
      expiresAt: Date.now() + FirestoreDatabaseAdapter.CACHE_TTL_MS,
    });
    return user;
  }

  async saveUser(user: UserProfile): Promise<void> {
    const normalized = { ...user, email: user.email.trim().toLowerCase() };
    this.userCache.set(user.uid, {
      value: normalized,
      expiresAt: Date.now() + FirestoreDatabaseAdapter.CACHE_TTL_MS,
    });
    await (await this.db())
      .collection(this.colName("users"))
      .doc(user.uid)
      .set(normalized, { merge: true });
  }

  async getCredentialByEmail(email: string): Promise<StoredAuthCredential | null> {
    const norm = email.trim().toLowerCase();
    const qs = await (await this.db())
      .collection(this.colName("authCredentials"))
      .where("emailNormalized", "==", norm)
      .limit(1)
      .get();
    return qs.empty ? null : (qs.docs[0]!.data() as StoredAuthCredential);
  }

  async getCredentialByUid(uid: string): Promise<StoredAuthCredential | null> {
    const snap = await (await this.db())
      .collection(this.colName("authCredentials"))
      .doc(uid)
      .get();
    return snap.exists ? (snap.data() as StoredAuthCredential) : null;
  }

  async saveCredential(cred: StoredAuthCredential): Promise<void> {
    await (await this.db())
      .collection(this.colName("authCredentials"))
      .doc(cred.uid)
      .set(cred, { merge: true });
  }

  async clearFailedCredentialEmail(failure: FailedCredentialEmail): Promise<void> {
    const db = await this.db();
    const ref = db.collection(this.colName("authCredentials")).doc(failure.uid);
    await db.runTransaction(async (tx) => {
      const credential = (await tx.get(ref)).data() as StoredAuthCredential | undefined;
      const updated = credential && credentialAfterFailedEmail(credential, failure);
      if (updated) tx.set(ref, updated, { merge: true });
    });
  }

  async getSession(sid: string): Promise<StoredAuthSession | null> {
    const hit = this.sessionCache.get(sid);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.value;
    }
    const snap = await (await this.db())
      .collection(this.colName("authSessions"))
      .doc(sid)
      .get();
    if (!snap.exists) {
      this.sessionCache.delete(sid);
      return null;
    }
    const session = snap.data() as StoredAuthSession;
    this.sessionCache.set(sid, {
      value: session,
      expiresAt: Date.now() + FirestoreDatabaseAdapter.CACHE_TTL_MS,
    });
    return session;
  }

  async saveSession(session: StoredAuthSession): Promise<void> {
    this.sessionCache.set(session.sid, {
      value: session,
      expiresAt: Date.now() + FirestoreDatabaseAdapter.CACHE_TTL_MS,
    });
    await (await this.db())
      .collection(this.colName("authSessions"))
      .doc(session.sid)
      .set(session);
  }

  async revokeSession(sid: string): Promise<void> {
    this.sessionCache.delete(sid);
    await (await this.db())
      .collection(this.colName("authSessions"))
      .doc(sid)
      .set({ revokedAt: new Date().toISOString() }, { merge: true });
  }

  async revokeAllUserSessions(uid: string): Promise<void> {
    for (const [sid, entry] of this.sessionCache.entries()) {
      if (entry.value.uid === uid) {
        this.sessionCache.delete(sid);
      }
    }
    const db = await this.db();
    const qs = await db
      .collection(this.colName("authSessions"))
      .where("uid", "==", uid)
      .get();
    const batch = db.batch();
    const now = new Date().toISOString();
    for (const doc of qs.docs) {
      batch.set(doc.ref, { revokedAt: now }, { merge: true });
    }
    await batch.commit();
  }

  async createClassroom(classroom: Classroom): Promise<void> {
    await (await this.db())
      .collection(this.colName("classrooms"))
      .doc(classroom.id)
      .set(classroom);
  }

  async getClassroomById(classroomId: string): Promise<Classroom | null> {
    const snap = await (await this.db())
      .collection(this.colName("classrooms"))
      .doc(classroomId)
      .get();
    return snap.exists ? (snap.data() as Classroom) : null;
  }

  async getClassroomByCode(enrollmentCode: string): Promise<Classroom | null> {
    const code = enrollmentCode.trim().toUpperCase();
    const qs = await (await this.db())
      .collection(this.colName("classrooms"))
      .where("enrollmentCode", "==", code)
      .limit(1)
      .get();
    return qs.empty ? null : (qs.docs[0]!.data() as Classroom);
  }

  async listTeacherClassrooms(teacherId: string): Promise<Classroom[]> {
    const qs = await (await this.db())
      .collection(this.colName("classrooms"))
      .where("teacherId", "==", teacherId)
      .get();
    return qs.docs
      .map((d) => d.data() as Classroom)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createEnrollment(enrollment: Enrollment): Promise<void> {
    const db = await this.db();
    const enrollRef = db
      .collection(this.colName("enrollments"))
      .doc(`${enrollment.classroomId}__${enrollment.studentId}`);
    const clsRef = db
      .collection(this.colName("classrooms"))
      .doc(enrollment.classroomId);

    await db.runTransaction(async (tx) => {
      const existing = await tx.get(enrollRef);
      const clsSnap = await tx.get(clsRef);
      tx.set(enrollRef, enrollment);
      if (!existing.exists && clsSnap.exists) {
        const cls = clsSnap.data() as Classroom;
        tx.update(clsRef, { studentCount: (cls.studentCount ?? 0) + 1 });
      }
    });
  }

  async removeEnrollment(
    classroomId: string,
    studentId: string
  ): Promise<boolean> {
    const db = await this.db();
    const enrollRef = db
      .collection(this.colName("enrollments"))
      .doc(`${classroomId}__${studentId}`);
    const clsRef = db.collection(this.colName("classrooms")).doc(classroomId);

    return db.runTransaction(async (tx) => {
      const existing = await tx.get(enrollRef);
      if (!existing.exists) return false;
      const clsSnap = await tx.get(clsRef);
      tx.delete(enrollRef);
      if (clsSnap.exists) {
        const cls = clsSnap.data() as Classroom;
        tx.update(clsRef, {
          studentCount: Math.max(0, (cls.studentCount ?? 1) - 1),
        });
      }
      return true;
    });
  }

  async listStudentEnrollments(studentId: string): Promise<Enrollment[]> {
    const qs = await (await this.db())
      .collection(this.colName("enrollments"))
      .where("studentId", "==", studentId)
      .get();
    return qs.docs
      .map((d) => d.data() as Enrollment)
      .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt));
  }

  async listClassroomEnrollments(classroomId: string): Promise<Enrollment[]> {
    const qs = await (await this.db())
      .collection(this.colName("enrollments"))
      .where("classroomId", "==", classroomId)
      .get();
    return qs.docs
      .map((d) => d.data() as Enrollment)
      .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt));
  }

  async getEnrollment(
    classroomId: string,
    studentId: string
  ): Promise<Enrollment | null> {
    const snap = await (await this.db())
      .collection(this.colName("enrollments"))
      .doc(`${classroomId}__${studentId}`)
      .get();
    return snap.exists ? (snap.data() as Enrollment) : null;
  }

  async saveStudentAssessment(
    ownerUserId: string,
    assessment: Assessment
  ): Promise<void> {
    await (await this.db())
      .collection(this.colName("assessments"))
      .doc(assessment.id)
      .set({
        ...assessment,
        ownerUserId,
        updatedAt: new Date().toISOString(),
      });
  }

  async getStudentAssessment(
    ownerUserId: string,
    assessmentId: string
  ): Promise<Assessment | null> {
    const snap = await (await this.db())
      .collection(this.colName("assessments"))
      .doc(assessmentId)
      .get();
    if (!snap.exists) return null;
    const item = snap.data() as Assessment;
    return item.ownerUserId === ownerUserId ? item : null;
  }

  async listStudentAssessments(ownerUserId: string): Promise<Assessment[]> {
    const qs = await (await this.db())
      .collection(this.colName("assessments"))
      .where("ownerUserId", "==", ownerUserId)
      .get();
    return qs.docs
      .map((d) => d.data() as Assessment)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async updateStudentAssessmentLifecycle(
    ownerUserId: string,
    assessmentId: string,
    status: AssessmentLifecycleStatus,
    extra?: Partial<Assessment>
  ): Promise<Assessment | null> {
    const existing = await this.getStudentAssessment(ownerUserId, assessmentId);
    if (!existing) return null;
    const updated: Assessment = {
      ...existing,
      ...extra,
      lifecycleStatus: status,
      updatedAt: new Date().toISOString(),
    };
    await (await this.db())
      .collection(this.colName("assessments"))
      .doc(assessmentId)
      .set(updated, { merge: true });
    return updated;
  }

  async saveAttempt(attempt: AssessmentAttemptRecord): Promise<void> {
    await (await this.db())
      .collection(this.colName("assessmentAttempts"))
      .doc(attempt.id)
      .set(attempt, { merge: true });
  }

  async getAttemptByAssessment(
    ownerUserId: string,
    assessmentId: string
  ): Promise<AssessmentAttemptRecord | null> {
    const snap = await (await this.db())
      .collection(this.colName("assessmentAttempts"))
      .doc(`attempt_${assessmentId}`)
      .get();
    if (!snap.exists) return null;
    const item = snap.data() as AssessmentAttemptRecord;
    return item.ownerUserId === ownerUserId ? item : null;
  }

  async saveCompletedEvaluation(params: {
    ownerUserId: string;
    assessment: Assessment;
    result: AssessmentResult;
    masteryProfile: ConceptMasteryRecord[];
    revisionPlan: StoredRevisionPlan;
  }): Promise<void> {
    const db = await this.db();
    const now = new Date().toISOString();

    await db.runTransaction(async (tx) => {
      const assessRef = db
        .collection(this.colName("assessments"))
        .doc(params.assessment.id);
      const attemptRef = db
        .collection(this.colName("assessmentAttempts"))
        .doc(`attempt_${params.assessment.id}`);
      const resultRef = db
        .collection(this.colName("assessmentResults"))
        .doc(params.result.id);
      const masteryRef = db
        .collection(this.colName("masteryProfiles"))
        .doc(params.ownerUserId);
      const planRef = db
        .collection(this.colName("revisionPlans"))
        .doc(params.revisionPlan.id);

      tx.set(assessRef, {
        ...params.assessment,
        ownerUserId: params.ownerUserId,
        lifecycleStatus: "completed",
        completedResultId: params.result.id,
        lastEvaluationError: null,
        updatedAt: now,
      });

      tx.set(attemptRef, {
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
      });

      tx.set(resultRef, {
        ...params.result,
        ownerUserId: params.ownerUserId,
      });

      tx.set(masteryRef, {
        userId: params.ownerUserId,
        updatedAt: now,
        concepts: params.masteryProfile,
      });

      tx.set(planRef, params.revisionPlan);
    });
  }

  async listStudentResults(ownerUserId: string): Promise<AssessmentResult[]> {
    const qs = await (await this.db())
      .collection(this.colName("assessmentResults"))
      .where("ownerUserId", "==", ownerUserId)
      .get();
    return qs.docs
      .map((d) => d.data() as AssessmentResult)
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  }

  async findResultByAssessmentId(
    ownerUserId: string,
    assessmentId: string
  ): Promise<AssessmentResult | null> {
    const qs = await (await this.db())
      .collection(this.colName("assessmentResults"))
      .where("ownerUserId", "==", ownerUserId)
      .where("assessmentId", "==", assessmentId)
      .limit(1)
      .get();
    return qs.empty ? null : (qs.docs[0]!.data() as AssessmentResult);
  }

  async getMasteryProfile(userId: string): Promise<ConceptMasteryRecord[]> {
    const snap = await (await this.db())
      .collection(this.colName("masteryProfiles"))
      .doc(userId)
      .get();
    if (!snap.exists) return [];
    const data = snap.data() as { concepts?: ConceptMasteryRecord[] };
    return data.concepts ?? [];
  }

  async saveMasteryProfile(
    userId: string,
    concepts: ConceptMasteryRecord[]
  ): Promise<void> {
    await (await this.db())
      .collection(this.colName("masteryProfiles"))
      .doc(userId)
      .set({
        userId,
        updatedAt: new Date().toISOString(),
        concepts,
      });
  }

  async listRevisionPlans(userId: string): Promise<StoredRevisionPlan[]> {
    const qs = await (await this.db())
      .collection(this.colName("revisionPlans"))
      .where("userId", "==", userId)
      .get();
    return qs.docs
      .map((d) => d.data() as StoredRevisionPlan)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async saveQuestionPaper(teacherId: string, paper: Assessment): Promise<void> {
    await (await this.db())
      .collection(this.colName("questionPapers"))
      .doc(paper.id)
      .set({
        ...paper,
        ownerUserId: teacherId,
        updatedAt: new Date().toISOString(),
      });
  }

  async listQuestionPapers(teacherId: string): Promise<Assessment[]> {
    const qs = await (await this.db())
      .collection(this.colName("questionPapers"))
      .where("ownerUserId", "==", teacherId)
      .get();
    return qs.docs
      .map((d) => d.data() as Assessment)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getQuestionPaper(
    teacherId: string,
    paperId: string
  ): Promise<Assessment | null> {
    const snap = await (await this.db())
      .collection(this.colName("questionPapers"))
      .doc(paperId)
      .get();
    if (!snap.exists) return null;
    const item = snap.data() as Assessment;
    return item.ownerUserId === teacherId ? item : null;
  }

  async getTutorConversation(userId: string): Promise<TutorChatMessage[]> {
    const snap = await (await this.db())
      .collection(this.colName("tutorConversations"))
      .doc(userId)
      .get();
    if (!snap.exists) return [];
    const data = snap.data() as { messages?: TutorChatMessage[] };
    return data.messages ?? [];
  }

  async saveTutorConversation(
    userId: string,
    messages: TutorChatMessage[]
  ): Promise<void> {
    await (await this.db())
      .collection(this.colName("tutorConversations"))
      .doc(userId)
      .set({
        userId,
        updatedAt: new Date().toISOString(),
        messages: messages.slice(-50),
      });
  }

  async createUserWithCredentialAndSession(params: {
    user: UserProfile;
    credential?: StoredAuthCredential;
    session: StoredAuthSession;
  }): Promise<void> {
    const db = await this.db();
    const norm = params.user.email.trim().toLowerCase();
    const existing = await this.getUserByEmail(norm);
    if (existing) {
      const err = new Error(
        "An account with this email address already exists. Please sign in instead."
      );
      err.name = "PostgresUniqueViolationError";
      throw err;
    }
    const batch = db.batch();
    const normalizedUser = { ...params.user, email: norm };
    batch.set(db.collection(this.colName("users")).doc(params.user.uid), normalizedUser);
    if (params.credential) {
      batch.set(
        db.collection(this.colName("authCredentials")).doc(params.credential.uid),
        { ...params.credential, emailNormalized: norm }
      );
    }
    batch.set(
      db.collection(this.colName("authSessions")).doc(params.session.sid),
      params.session
    );
    await batch.commit();
    this.userCache.set(params.user.uid, {
      value: normalizedUser,
      expiresAt: Date.now() + FirestoreDatabaseAdapter.CACHE_TTL_MS,
    });
    this.sessionCache.set(params.session.sid, {
      value: params.session,
      expiresAt: Date.now() + FirestoreDatabaseAdapter.CACHE_TTL_MS,
    });
  }

  async consumeEmailVerificationAtomic(params: {
    uid?: string;
    email?: string;
    codeHash?: string;
    tokenHash?: string;
    maxAttempts: number;
  }): Promise<ConsumeEmailVerificationResult> {
    const db = await this.db();
    const resolvedUser = params.uid
      ? await this.getUserById(params.uid)
      : await this.getUserByEmail(params.email ?? "");
    if (!resolvedUser) return { outcome: "not_found" };

    const userRef = db.collection(this.colName("users")).doc(resolvedUser.uid);
    const credRef = db.collection(this.colName("authCredentials")).doc(resolvedUser.uid);

    const out = await db.runTransaction(async (tx): Promise<ConsumeEmailVerificationResult> => {
      const [uSnap, cSnap] = await Promise.all([tx.get(userRef), tx.get(credRef)]);
      if (!uSnap.exists || !cSnap.exists) return { outcome: "not_found" };
      const user = uSnap.data() as UserProfile;
      if (user.emailVerified) return { outcome: "already_verified", user };
      const cred = cSnap.data() as StoredAuthCredential;

      const expiresMs = cred.verificationCodeExpiresAt
        ? new Date(cred.verificationCodeExpiresAt).getTime()
        : 0;
      if (!expiresMs || expiresMs <= Date.now()) return { outcome: "expired" };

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
        tx.set(
          credRef,
          {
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
          },
          { merge: true }
        );
        return { outcome: exhausted ? "locked" : "invalid_code", exhaustedNow: exhausted };
      }

      const updatedUser: UserProfile = {
        ...user,
        emailVerified: true,
        updatedAt: now,
      };
      tx.set(userRef, updatedUser, { merge: true });
      tx.set(
        credRef,
        {
          ...cred,
          verificationCodeHash: null,
          verificationTokenHash: null,
          verificationCodeExpiresAt: null,
          verificationAttempts: 0,
          updatedAt: now,
        },
        { merge: true }
      );
      return { outcome: "verified", user: updatedUser };
    });

    this.userCache.delete(resolvedUser.uid);
    return out;
  }

  async issueResendVerificationAtomic(params: {
    uid: string;
    cooldownSeconds: number;
    codeHash: string;
    tokenHash: string;
    expiresAt: string;
  }): Promise<IssueResendVerificationResult> {
    const db = await this.db();
    const userRef = db.collection(this.colName("users")).doc(params.uid);
    const credRef = db.collection(this.colName("authCredentials")).doc(params.uid);

    return db.runTransaction(async (tx): Promise<IssueResendVerificationResult> => {
      const [uSnap, cSnap] = await Promise.all([tx.get(userRef), tx.get(credRef)]);
      if (!uSnap.exists || !cSnap.exists) return { outcome: "not_found" };
      const user = uSnap.data() as UserProfile;
      if (user.emailVerified) return { outcome: "already_verified", user };
      const cred = cSnap.data() as StoredAuthCredential;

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
      tx.set(
        credRef,
        {
          ...cred,
          verificationCodeHash: params.codeHash,
          verificationTokenHash: params.tokenHash,
          verificationCodeExpiresAt: params.expiresAt,
          verificationAttempts: 0,
          lastVerificationSentAt: now,
          updatedAt: now,
        },
        { merge: true }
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
    const user = await this.getUserByEmail(params.email);
    if (!user) return { outcome: "not_found" };
    const db = await this.db();
    const credRef = db.collection(this.colName("authCredentials")).doc(user.uid);

    return db.runTransaction(async (tx): Promise<IssuePasswordResetResult> => {
      const cSnap = await tx.get(credRef);
      if (!cSnap.exists) return { outcome: "not_found" };
      const cred = cSnap.data() as StoredAuthCredential;

      const cooldownMs = params.cooldownSeconds * 1000;
      if (cred.lastResetSentAt) {
        const elapsed = Date.now() - new Date(cred.lastResetSentAt).getTime();
        if (elapsed < cooldownMs) {
          return { outcome: "cooldown" };
        }
      }

      const now = new Date().toISOString();
      tx.set(
        credRef,
        {
          ...cred,
          resetTokenHash: params.resetTokenHash,
          resetTokenExpiresAt: params.expiresAt,
          lastResetSentAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      return { outcome: "issued", user };
    });
  }

  async consumePasswordResetAtomic(params: {
    email: string;
    tokenHash: string;
    newPasswordHash: string;
  }): Promise<ConsumePasswordResetResult> {
    const user = await this.getUserByEmail(params.email);
    if (!user) return { outcome: "invalid" };
    const db = await this.db();
    const credRef = db.collection(this.colName("authCredentials")).doc(user.uid);

    const res = await db.runTransaction(async (tx): Promise<ConsumePasswordResetResult> => {
      const cSnap = await tx.get(credRef);
      if (!cSnap.exists) return { outcome: "invalid" };
      const cred = cSnap.data() as StoredAuthCredential;
      if (
        !cred.resetTokenHash ||
        !cred.resetTokenExpiresAt ||
        new Date(cred.resetTokenExpiresAt).getTime() <= Date.now() ||
        !timingSafeHexEquals(params.tokenHash, cred.resetTokenHash)
      ) {
        return { outcome: "invalid" };
      }

      tx.set(
        credRef,
        {
          ...cred,
          passwordHash: params.newPasswordHash,
          resetTokenHash: null,
          resetTokenExpiresAt: null,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      return { outcome: "reset", user };
    });

    if (res.outcome === "reset") {
      await this.revokeAllUserSessions(user.uid);
    }
    return res;
  }

  async rotatePasswordAndRevokeSessionsAtomic(params: {
    uid: string;
    newPasswordHash: string;
    newSession: StoredAuthSession;
  }): Promise<void> {
    const cred = await this.getCredentialByUid(params.uid);
    if (!cred) throw new Error("Credential record missing.");
    await this.saveCredential({
      ...cred,
      passwordHash: params.newPasswordHash,
      resetTokenHash: null,
      resetTokenExpiresAt: null,
      updatedAt: new Date().toISOString(),
    });
    await this.revokeAllUserSessions(params.uid);
    await this.saveSession(params.newSession);
  }

  async clearUserWorkspaceData(uid: string): Promise<WorkspaceDeletionSummary> {
    const db = await this.db();
    const collectionsToQuery: { col: string; field: string }[] = [
      { col: "assessmentResults", field: "ownerUserId" },
      { col: "assessmentAttempts", field: "ownerUserId" },
      { col: "assessments", field: "ownerUserId" },
      { col: "revisionPlans", field: "userId" },
      { col: "questionPapers", field: "ownerUserId" },
    ];

    let deletedAssessments = 0;
    let deletedResults = 0;
    let deletedPapers = 0;

    for (const item of collectionsToQuery) {
      const qs = await db
        .collection(this.colName(item.col))
        .where(item.field, "==", uid)
        .get();
      if (!qs.empty) {
        const batch = db.batch();
        for (const doc of qs.docs) {
          batch.delete(doc.ref);
        }
        await batch.commit();
        if (item.col === "assessments") deletedAssessments = qs.size;
        if (item.col === "assessmentResults") deletedResults = qs.size;
        if (item.col === "questionPapers") deletedPapers = qs.size;
      }
    }

    await Promise.all([
      db.collection(this.colName("masteryProfiles")).doc(uid).delete(),
      db.collection(this.colName("tutorConversations")).doc(uid).delete(),
    ]);

    return { deletedAssessments, deletedResults, deletedPapers };
  }

  async consumeRateLimit(params: {
    bucketKey: string;
    limit: number;
    windowSeconds?: number;
  }): Promise<RateLimitConsumptionResult> {
    const windowSec = params.windowSeconds ?? 60;
    const nowMs = Date.now();
    const windowMs = windowSec * 1000;
    const windowStartMs = Math.floor(nowMs / windowMs) * windowMs;
    const docId = crypto
      .createHash("sha256")
      .update(`${params.bucketKey}::${windowStartMs}`)
      .digest("hex");
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((windowStartMs + windowMs - nowMs) / 1000)
    );

    const db = await this.db();
    const ref = db.collection(this.colName("rateLimitCounters")).doc(docId);
    const hits = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const next = ((snap.data()?.hitCount as number | undefined) ?? 0) + 1;
      tx.set(ref, {
        bucketKey: params.bucketKey,
        hitCount: next,
        expiresAt: new Date(windowStartMs + windowMs * 2).toISOString(),
      });
      return next;
    });

    if (hits > params.limit) {
      return { allowed: false, remaining: 0, retryAfterSeconds };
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
    const ttl = params.ttlSeconds ?? 180;
    const docId = `${params.ownerUserId}__${params.assessmentId}`;
    const db = await this.db();
    const ref = db.collection(this.colName("evaluationLocks")).doc(docId);

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const now = Date.now();
      if (snap.exists) {
        const exp = new Date(String(snap.data()?.expiresAt ?? 0)).getTime();
        if (exp > now) return false;
      }
      tx.set(ref, {
        ownerUserId: params.ownerUserId,
        assessmentId: params.assessmentId,
        lockedAt: params.lockedAt ?? new Date(now).toISOString(),
        expiresAt: new Date(now + ttl * 1000).toISOString(),
      });
      return true;
    });
  }

  async releaseEvaluationLock(params: {
    ownerUserId: string;
    assessmentId: string;
    lockedAt?: string;
  }): Promise<void> {
    const docId = `${params.ownerUserId}__${params.assessmentId}`;
    const db = await this.db();
    const ref = db.collection(this.colName("evaluationLocks")).doc(docId);
    await db.runTransaction(async (tx) => {
      const lock = await tx.get(ref);
      if (lock.exists && (!params.lockedAt || lock.data()?.lockedAt === params.lockedAt)) tx.delete(ref);
    });
  }
}

let activeAdapter: DatabaseAdapter | null = null;
let activeProviderKey: string | null = null;

export function getDatabaseAdapter(): DatabaseAdapter {
  const provider = DB_CONFIG.provider;
  const cacheKey = `${provider}::${DB_CONFIG.databaseUrl ? "pg" : ""}::${DB_CONFIG.localDbPath}`;

  if (
    provider === "local" &&
    process.env.NODE_ENV === "production" &&
    !DB_CONFIG.allowLocalDbInProduction
  ) {
    throw new DatabaseConfigError(
      "Local file database is disabled in production because container/serverless filesystems are ephemeral. Configure DB_PROVIDER=postgres and DATABASE_URL for NeonDB PostgreSQL."
    );
  }

  if (provider === "postgres" && !DB_CONFIG.databaseUrl) {
    const variable = process.env.VERCEL_ENV === "preview" ? "PREVIEW_DATABASE_URL" : "DATABASE_URL";
    throw new DatabaseConfigError(
      `${variable} is required when DB_PROVIDER=postgres. Configure the Neon PostgreSQL connection for this environment.`
    );
  }

  if (!activeAdapter || activeProviderKey !== cacheKey) {
    if (provider === "postgres") {
      activeAdapter = new PostgresDatabaseAdapter(DB_CONFIG.databaseUrl);
    } else if (provider === "firestore") {
      activeAdapter = new FirestoreDatabaseAdapter();
    } else {
      activeAdapter = new LocalFileDatabaseAdapter();
    }
    activeProviderKey = cacheKey;
  }
  return activeAdapter;
}

export async function flushDatabaseWritesForTests(): Promise<void> {
  if (activeAdapter instanceof LocalFileDatabaseAdapter) {
    await activeAdapter.flushPendingWrites();
  }
}

export async function closeDatabaseAdapter(): Promise<void> {
  if (activeAdapter instanceof PostgresDatabaseAdapter) {
    await activeAdapter.close();
  }
  if (activeAdapter instanceof LocalFileDatabaseAdapter) {
    activeAdapter.dispose();
  }
  activeAdapter = null;
  activeProviderKey = null;
}

export function resetDatabaseAdapterCacheForTests(): void {
  if (activeAdapter instanceof LocalFileDatabaseAdapter) {
    activeAdapter.dispose();
  }
  if (activeAdapter instanceof PostgresDatabaseAdapter) {
    void activeAdapter.close();
  }
  activeAdapter = null;
  activeProviderKey = null;
}
