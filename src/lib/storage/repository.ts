import "server-only";
import {
  getDatabaseAdapter,
  type WorkspaceDeletionSummary,
} from "@/lib/db/adapter";
import type {
  Assessment,
  AssessmentLifecycleStatus,
  AssessmentResult,
  ConceptMasteryRecord,
  TutorChatMessage,
} from "@/lib/schemas";
import { createId } from "@/lib/utils";

/**
 * Multi-User Workspace Persistence Orchestrator.
 *
 * - For authenticated users (`workspaceId = "user:<uid>"`), persists records across the
 *   dedicated structured database collections (`assessments`, `assessmentAttempts`,
 *   `assessmentResults`, `masteryProfiles`, `revisionPlans`, `questionPapers`, `tutorConversations`)
 *   and coordinates distributed evaluation concurrency locks (`evaluation_locks`).
 * - For unauthenticated visitors (`workspaceId = "ws_<id>"`), returns an empty read-only shell
 *   (all Gemini AI generation, evaluation, adaptive, and tutoring endpoints strictly require
 *   authenticated & email-verified accounts).
 */

export interface WorkspaceSnapshot {
  workspaceId: string;
  updatedAt: string;
  assessments: Assessment[];
  results: AssessmentResult[];
  masteryProfile: ConceptMasteryRecord[];
  tutorHistory?: TutorChatMessage[];
}

const guestMemoryWorkspaces = new Map<string, WorkspaceSnapshot>();
const guestFallbackEvalLocks = new Set<string>();

function parseAuthenticatedUid(workspaceId: string): string | null {
  return workspaceId.startsWith("user:") ? workspaceId.slice(5) : null;
}

function emptyWorkspace(workspaceId: string): WorkspaceSnapshot {
  return {
    workspaceId,
    updatedAt: new Date().toISOString(),
    assessments: [],
    results: [],
    masteryProfile: [],
    tutorHistory: [],
  };
}

export const workspaceRepository = {
  async acquireEvaluationLock(
    workspaceId: string,
    assessmentId: string,
    ttlSeconds = 180,
    lockedAt?: string
  ): Promise<boolean> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      return getDatabaseAdapter().acquireEvaluationLock({
        ownerUserId: uid,
        assessmentId,
        ttlSeconds,
        lockedAt,
      });
    }
    const key = `${workspaceId}::${assessmentId}`;
    if (guestFallbackEvalLocks.has(key)) return false;
    guestFallbackEvalLocks.add(key);
    return true;
  },

  async releaseEvaluationLock(
    workspaceId: string,
    assessmentId: string,
    lockedAt?: string
  ): Promise<void> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      await getDatabaseAdapter().releaseEvaluationLock({
        ownerUserId: uid,
        assessmentId,
        lockedAt,
      });
      return;
    }
    guestFallbackEvalLocks.delete(`${workspaceId}::${assessmentId}`);
  },

  async clearWorkspace(workspaceId: string): Promise<WorkspaceDeletionSummary> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      return getDatabaseAdapter().clearUserWorkspaceData(uid);
    }
    guestMemoryWorkspaces.delete(workspaceId);
    return { deletedAssessments: 0, deletedResults: 0, deletedPapers: 0 };
  },

  async getWorkspace(workspaceId: string): Promise<WorkspaceSnapshot> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      const db = getDatabaseAdapter();
      const [studentAssessments, papers, results, masteryProfile, tutorHistory] =
        await Promise.all([
          db.listStudentAssessments(uid),
          db.listQuestionPapers(uid),
          db.listStudentResults(uid),
          db.getMasteryProfile(uid),
          db.getTutorConversation(uid),
        ]);

      return {
        workspaceId,
        updatedAt: new Date().toISOString(),
        assessments: [...papers, ...studentAssessments],
        results,
        masteryProfile,
        tutorHistory,
      };
    }

    return guestMemoryWorkspaces.get(workspaceId) ?? emptyWorkspace(workspaceId);
  },

  async saveAssessment(workspaceId: string, assessment: Assessment): Promise<void> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      const db = getDatabaseAdapter();
      if (assessment.mode === "educator") {
        await db.saveQuestionPaper(uid, assessment);
      } else {
        await db.saveStudentAssessment(uid, assessment);
        await db.saveAttempt({
          id: `attempt_${assessment.id}`,
          assessmentId: assessment.id,
          ownerUserId: uid,
          attemptNumber: assessment.attemptNumber ?? 1,
          status: assessment.lifecycleStatus ?? "ready",
          startedAt: assessment.createdAt,
          updatedAt: new Date().toISOString(),
          completedAt: null,
          resultId: null,
          lastError: null,
        });
      }
      return;
    }

    const current = await this.getWorkspace(workspaceId);
    const filtered = current.assessments.filter((a) => a.id !== assessment.id);
    await this.persistWorkspace(workspaceId, {
      ...current,
      updatedAt: new Date().toISOString(),
      assessments: [
        { ...assessment, updatedAt: new Date().toISOString() },
        ...filtered,
      ].slice(0, 40),
    });
  },

  async getAssessment(
    workspaceId: string,
    assessmentId: string
  ): Promise<Assessment | null> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      const db = getDatabaseAdapter();
      const studentItem = await db.getStudentAssessment(uid, assessmentId);
      if (studentItem) return studentItem;
      return db.getQuestionPaper(uid, assessmentId);
    }

    const current = await this.getWorkspace(workspaceId);
    return current.assessments.find((a) => a.id === assessmentId) ?? null;
  },

  async updateAssessmentLifecycle(
    workspaceId: string,
    assessmentId: string,
    status: AssessmentLifecycleStatus,
    extra?: Partial<Assessment>
  ): Promise<Assessment | null> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      const db = getDatabaseAdapter();
      const updated = await db.updateStudentAssessmentLifecycle(
        uid,
        assessmentId,
        status,
        extra
      );
      if (updated && db.providerName !== "postgres") {
        await db.saveAttempt({
          id: `attempt_${assessmentId}`,
          assessmentId,
          ownerUserId: uid,
          attemptNumber: updated.attemptNumber ?? 1,
          status,
          startedAt: updated.createdAt,
          updatedAt: new Date().toISOString(),
          completedAt: status === "completed" ? new Date().toISOString() : null,
          resultId: updated.completedResultId ?? null,
          lastError: updated.lastEvaluationError ?? null,
        });
      }
      return updated;
    }

    const current = await this.getWorkspace(workspaceId);
    let updatedItem: Assessment | null = null;
    const nextAssessments = current.assessments.map((a) => {
      if (a.id !== assessmentId) return a;
      updatedItem = {
        ...a,
        ...extra,
        lifecycleStatus: status,
        updatedAt: new Date().toISOString(),
      };
      return updatedItem;
    });

    if (updatedItem) {
      await this.persistWorkspace(workspaceId, {
        ...current,
        updatedAt: new Date().toISOString(),
        assessments: nextAssessments,
      });
    }
    return updatedItem;
  },

  async findCompletedResultForAssessment(
    workspaceId: string,
    assessmentId: string
  ): Promise<AssessmentResult | null> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      return getDatabaseAdapter().findResultByAssessmentId(uid, assessmentId);
    }
    const current = await this.getWorkspace(workspaceId);
    return current.results.find((r) => r.assessmentId === assessmentId) ?? null;
  },

  async saveEvaluationResult(
    workspaceId: string,
    assessment: Assessment,
    result: AssessmentResult,
    updatedMasteryProfile: ConceptMasteryRecord[]
  ): Promise<void> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      const db = getDatabaseAdapter();
      await db.saveCompletedEvaluation({
        ownerUserId: uid,
        assessment,
        result,
        masteryProfile: updatedMasteryProfile,
        revisionPlan: {
          id: createId("plan"),
          userId: uid,
          assessmentId: assessment.id,
          assessmentTitle: assessment.title,
          subject: assessment.subject,
          overallDecision: result.overallDecision,
          rationale: result.overallDecisionRationale,
          activities: result.revisionPlan,
          createdAt: result.submittedAt,
        },
      });
      return;
    }

    const current = await this.getWorkspace(workspaceId);
    const completedAssessment: Assessment = {
      ...assessment,
      lifecycleStatus: "completed",
      completedResultId: result.id,
      lastEvaluationError: null,
      updatedAt: new Date().toISOString(),
    };
    const otherAssessments = current.assessments.filter(
      (a) => a.id !== assessment.id
    );
    const filteredResults = current.results.filter(
      (r) => r.id !== result.id && r.assessmentId !== assessment.id
    );
    await this.persistWorkspace(workspaceId, {
      ...current,
      updatedAt: new Date().toISOString(),
      assessments: [completedAssessment, ...otherAssessments].slice(0, 40),
      results: [result, ...filteredResults].slice(0, 40),
      masteryProfile: updatedMasteryProfile,
    });
  },

  async saveTutorHistory(
    workspaceId: string,
    messages: TutorChatMessage[]
  ): Promise<void> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      await getDatabaseAdapter().saveTutorConversation(uid, messages);
      return;
    }
    const current = await this.getWorkspace(workspaceId);
    await this.persistWorkspace(workspaceId, {
      ...current,
      updatedAt: new Date().toISOString(),
      tutorHistory: messages.slice(-40),
    });
  },

  async persistWorkspace(
    workspaceId: string,
    snapshot: WorkspaceSnapshot
  ): Promise<void> {
    const uid = parseAuthenticatedUid(workspaceId);
    if (uid) {
      const db = getDatabaseAdapter();
      await db.saveMasteryProfile(uid, snapshot.masteryProfile);
      for (const a of snapshot.assessments) {
        if (a.mode === "educator") {
          await db.saveQuestionPaper(uid, a);
        } else {
          await db.saveStudentAssessment(uid, a);
        }
      }
      return;
    }

    guestMemoryWorkspaces.set(workspaceId, snapshot);
    if (guestMemoryWorkspaces.size > 500) {
      const oldestKey = guestMemoryWorkspaces.keys().next().value;
      if (oldestKey) guestMemoryWorkspaces.delete(oldestKey);
    }
  },
};
