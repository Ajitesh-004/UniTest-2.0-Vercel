"use client";

import { clearLegacyWorkspaceCache, draftStorageKey } from "@/lib/assessments/workspace-browser";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAuth } from "@/components/providers/AuthProvider";
import type {
  Assessment,
  AssessmentResult,
  Classroom,
  ClientAssessmentPayload,
  ConceptMasteryRecord,
  Enrollment,
  Question,
  TutorChatMessage,
  WorkspaceRole,
} from "@/lib/schemas";

export type ActiveSessionAssessment = Assessment | ClientAssessmentPayload;

interface ApiHealthInfo {
  configured: boolean;
  uploadLimits?: import("@/lib/assessments/upload-policy").UploadLimits;
}

export interface InProgressAttemptDraft {
  answers: Record<string, string>;
  currentIndex: number;
  elapsedSeconds: number;
  updatedAt: string;
}

export interface PaperQuestionEditDraft {
  editingQuestionId: string;
  editDraft: Question;
  updatedAt: string;
}

interface WorkspaceContextValue {
  hydrated: boolean;
  role: WorkspaceRole;
  setRole: (role: WorkspaceRole) => void;
  health: ApiHealthInfo | null;
  refreshHealth: () => Promise<void>;
  refreshFromServer: () => Promise<void>;
  educatorAssessments: Assessment[];
  studentAssessments: ActiveSessionAssessment[];
  activeAssessment: ActiveSessionAssessment | null;
  setActiveAssessment: (assessment: ActiveSessionAssessment | null) => void;
  results: AssessmentResult[];
  previewResults: AssessmentResult[];
  masteryProfile: ConceptMasteryRecord[];
  tutorHistory: TutorChatMessage[];
  saveTutorMessages: (messages: TutorChatMessage[]) => void;
  studentEnrollments: Enrollment[];
  teacherClassrooms: Classroom[];
  classroomsLoaded: boolean;
  refreshClassrooms: () => Promise<void>;
  inProgressDrafts: Record<string, InProgressAttemptDraft>;
  saveInProgressDraft: (assessmentId: string, draft: InProgressAttemptDraft) => void;
  paperEditDrafts: Record<string, PaperQuestionEditDraft>;
  savePaperEditDraft: (
    paperId: string,
    draft: PaperQuestionEditDraft | null
  ) => void;
  saveGeneratedAssessment: (assessment: ActiveSessionAssessment) => void;
  updateEducatorAssessment: (assessment: Assessment) => void;
  recordEvaluationResult: (result: AssessmentResult) => void;
  startRetakeAssessment: (
    assessmentId: string,
    sealedGradingVault?: string
  ) => Promise<ClientAssessmentPayload>;
  abandonAssessment: (assessmentId: string) => Promise<void>;
  startEducatorPreviewAsStudent: (
    paper: Assessment
  ) => Promise<ClientAssessmentPayload>;
  clearLocalWorkspace: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

interface BrowserDrafts {
  inProgressDrafts?: Record<string, InProgressAttemptDraft>;
  paperEditDrafts?: Record<string, PaperQuestionEditDraft>;
}

function isAssessmentStillActive(
  a: ActiveSessionAssessment,
  completedAssessmentIds: Set<string>
): boolean {
  if (a.mode === "educator") return false;
  if (completedAssessmentIds.has(a.id)) return false;
  const status = a.lifecycleStatus ?? "ready";
  return (
    status === "ready" ||
    status === "in_progress" ||
    status === "evaluating" ||
    status === "evaluation_failed"
  );
}

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  return <WorkspaceScope key={user?.uid ?? "guest"}>{children}</WorkspaceScope>;
}

function WorkspaceScope({ children }: { children: React.ReactNode }) {
  const { user, authLoading } = useAuth();

  const [hydrated, setHydrated] = useState(false);
  const [role, setRoleState] = useState<WorkspaceRole>("student");
  const [health, setHealth] = useState<ApiHealthInfo | null>(null);
  const [educatorAssessments, setEducatorAssessments] = useState<Assessment[]>([]);
  const [studentAssessments, setStudentAssessments] = useState<
    ActiveSessionAssessment[]
  >([]);
  const [activeAssessment, setActiveAssessment] =
    useState<ActiveSessionAssessment | null>(null);
  const [results, setResults] = useState<AssessmentResult[]>([]);
  const [previewResults, setPreviewResults] = useState<AssessmentResult[]>([]);
  const [masteryProfile, setMasteryProfile] = useState<ConceptMasteryRecord[]>([]);
  const [tutorHistory, setTutorHistory] = useState<TutorChatMessage[]>([]);
  const [studentEnrollments, setStudentEnrollments] = useState<Enrollment[]>([]);
  const [teacherClassrooms, setTeacherClassrooms] = useState<Classroom[]>([]);
  const [classroomsLoaded, setClassroomsLoaded] = useState(false);
  const [inProgressDrafts, setInProgressDrafts] = useState<
    Record<string, InProgressAttemptDraft>
  >({});
  const [paperEditDrafts, setPaperEditDrafts] = useState<
    Record<string, PaperQuestionEditDraft>
  >({});

  const lastHealthFetchRef = useRef<number>(0);
  const inflightClassroomsRef = useRef<Promise<void> | null>(null);

  const storageKey = user ? draftStorageKey(user.uid) : null;

  useEffect(() => {
    try {
      clearLegacyWorkspaceCache(window.localStorage);
    } catch {
      // Storage may be unavailable in this browser.
    }
    if (!storageKey) return;
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      const drafts: BrowserDrafts = raw ? JSON.parse(raw) : {};
      setInProgressDrafts(drafts.inProgressDrafts ?? {});
      setPaperEditDrafts(drafts.paperEditDrafts ?? {});
    } catch {
      // An unavailable or malformed draft is ignored.
    }
  }, [storageKey]);

  // Lock workspace role to authenticated user's authoritative role
  useEffect(() => {
    if (user) {
      setRoleState(user.role === "teacher" ? "educator" : "student");
    } else {
      setRoleState("student");
    }
  }, [user]);

  const refreshHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/health");
      if (!res.ok) return;
      const data = await res.json();
      lastHealthFetchRef.current = Date.now();
      setHealth({
        configured: Boolean(data?.gemini?.configured),
        uploadLimits: data?.uploadLimits,
      });
    } catch {
      // Non-fatal
    }
  }, []);

  const refreshClassrooms = useCallback(async () => {
    if (!user) {
      setStudentEnrollments([]);
      setTeacherClassrooms([]);
      setClassroomsLoaded(true);
      return;
    }
    if (inflightClassroomsRef.current) {
      return inflightClassroomsRef.current;
    }

    const req = (async () => {
      try {
        const res = await fetch("/api/classrooms", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (user.role === "student" && Array.isArray(data.enrollments)) {
          setStudentEnrollments(data.enrollments);
        } else if (user.role === "teacher" && Array.isArray(data.classrooms)) {
          setTeacherClassrooms(data.classrooms);
        }
      } catch {
        // Offline safe
      } finally {
        setClassroomsLoaded(true);
        inflightClassroomsRef.current = null;
      }
    })();

    inflightClassroomsRef.current = req;
    return req;
  }, [user]);

  const refreshFromServer = useCallback(async () => {
    try {
      const [wsRes] = await Promise.all([
        fetch("/api/workspace", { cache: "no-store" }),
        refreshClassrooms(),
      ]);
      if (!wsRes.ok) return;
      const data = await wsRes.json();
      if (user ? data.workspaceId !== `user:${user.uid}` : !data.workspaceId?.startsWith("ws_")) return;

      const serverResults: AssessmentResult[] = Array.isArray(data.results) ? data.results : [];
      const completedIds = new Set(serverResults.map((result) => result.assessmentId));
      const serverActive = (Array.isArray(data.activeStudentAssessments)
        ? data.activeStudentAssessments as ActiveSessionAssessment[]
        : []
      ).filter((assessment) => isAssessmentStillActive(assessment, completedIds));

      setResults(serverResults);
      setStudentAssessments(serverActive);
      setActiveAssessment(serverActive[0] ?? null);
      setMasteryProfile(Array.isArray(data.masteryProfile) ? data.masteryProfile : []);
      setEducatorAssessments(Array.isArray(data.educatorAssessments) ? data.educatorAssessments : []);
      setTutorHistory(Array.isArray(data.tutorHistory) ? data.tutorHistory : []);
    } catch {
      // Private workspace data stays in memory if the server becomes unavailable.
    } finally {
      setHydrated(true);
    }
  }, [user, refreshClassrooms]);

  useEffect(() => {
    if (authLoading) return;
    if (Date.now() - lastHealthFetchRef.current > 120_000) void refreshHealth();
    void refreshFromServer();
  }, [authLoading, refreshHealth, refreshFromServer]);

  useEffect(() => {
    if (!hydrated || authLoading || !storageKey) return;
    try {
      const drafts: BrowserDrafts = { inProgressDrafts, paperEditDrafts };
      window.sessionStorage.setItem(storageKey, JSON.stringify(drafts));
    } catch {
      // Storage may be unavailable or full.
    }
  }, [hydrated, authLoading, storageKey, inProgressDrafts, paperEditDrafts]);

  const setRole = useCallback(
    (nextRole: WorkspaceRole) => {
      if (user) return;
      setRoleState(nextRole);
    },
    [user]
  );

  const saveInProgressDraft = useCallback(
    (assessmentId: string, draft: InProgressAttemptDraft) => {
      setInProgressDrafts((prev) => ({
        ...prev,
        [assessmentId]: draft,
      }));
    },
    []
  );

  const savePaperEditDraft = useCallback(
    (paperId: string, draft: PaperQuestionEditDraft | null) => {
      setPaperEditDrafts((prev) => {
        const copy = { ...prev };
        if (draft === null) {
          delete copy[paperId];
        } else {
          copy[paperId] = draft;
        }
        return copy;
      });
    },
    []
  );

  const saveTutorMessages = useCallback((messages: TutorChatMessage[]) => {
    setTutorHistory(messages);
    fetch("/api/workspace", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tutorHistory: messages }),
    }).catch(() => {});
  }, []);

  const saveGeneratedAssessment = useCallback(
    (assessment: ActiveSessionAssessment) => {
      setActiveAssessment(assessment);

      if (assessment.mode === "educator" && !("sealedGradingVault" in assessment)) {
        setEducatorAssessments((prev) => [
          assessment,
          ...prev.filter((a) => a.id !== assessment.id),
        ]);
      } else {
        const normalized: ActiveSessionAssessment = {
          ...assessment,
          lifecycleStatus: assessment.lifecycleStatus ?? "ready",
        };
        setStudentAssessments((prev) => [
          normalized,
          ...prev.filter((a) => a.id !== normalized.id),
        ]);

        if (!assessment.isPreview) {
          setMasteryProfile((prev) => {
            const existingKeys = new Set(
              prev.map((m) => m.concept.trim().toLowerCase())
            );
            const additions: ConceptMasteryRecord[] = (
              assessment.extractedConcepts ?? []
            )
              .filter((c) => !existingKeys.has(c.name.trim().toLowerCase()))
              .map((c) => ({
                concept: c.name,
                topic: c.topic || assessment.subject,
                subject: assessment.subject,
                status: "unassessed",
                masteryScore: null,
                previousScore: null,
                delta: null,
                questionsAttempted: 0,
                highestBloomDemonstrated: null,
                misconceptions: [],
                recommendedAction: "practice",
                explanation:
                  "Concept identified in learning material; not yet practiced.",
                lastAssessedAt: null,
                history: [],
              }));
            return additions.length > 0 ? [...prev, ...additions] : prev;
          });
        }
      }
    },
    []
  );

  const updateEducatorAssessment = useCallback((updated: Assessment) => {
    setActiveAssessment((cur) => (cur?.id === updated.id ? updated : cur));
    setEducatorAssessments((prev) => {
      const exists = prev.some((a) => a.id === updated.id);
      return exists
        ? prev.map((a) => (a.id === updated.id ? updated : a))
        : [updated, ...prev];
    });

    fetch("/api/workspace", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ educatorAssessment: updated }),
    }).catch(() => {});
  }, []);

  const recordEvaluationResult = useCallback((result: AssessmentResult) => {
    setInProgressDrafts((prev) => {
      const copy = { ...prev };
      delete copy[result.assessmentId];
      return copy;
    });

    setStudentAssessments((prev) => {
      const remaining = prev.filter((a) => a.id !== result.assessmentId);
      setActiveAssessment((cur) => {
        if (!cur || cur.id === result.assessmentId) {
          return remaining[0] ?? null;
        }
        return cur;
      });
      return remaining;
    });

    if (result.isPreview) {
      setPreviewResults((prev) => [
        result,
        ...prev.filter((r) => r.id !== result.id),
      ]);
      return;
    }

    setResults((prev) => [result, ...prev.filter((r) => r.id !== result.id)]);
    setMasteryProfile(result.updatedMasteryProfile);
  }, []);

  const startRetakeAssessment = useCallback(
    async (
      assessmentId: string,
      sealedGradingVault?: string
    ): Promise<ClientAssessmentPayload> => {
      const res = await fetch("/api/assessments/retake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assessmentId, sealedGradingVault }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Could not start retake attempt.");
      }
      const nextAttempt = data.assessment as ClientAssessmentPayload;
      saveGeneratedAssessment(nextAttempt);
      return nextAttempt;
    },
    [saveGeneratedAssessment]
  );

  const abandonAssessment = useCallback(async (assessmentId: string) => {
    await fetch("/api/assessments/abandon", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assessmentId, status: "abandoned" }),
    }).catch(() => {});

    setInProgressDrafts((prev) => {
      const copy = { ...prev };
      delete copy[assessmentId];
      return copy;
    });

    setStudentAssessments((prev) => {
      const remaining = prev.filter((a) => a.id !== assessmentId);
      setActiveAssessment((cur) =>
        cur?.id === assessmentId ? remaining[0] ?? null : cur
      );
      return remaining;
    });
  }, []);

  const startEducatorPreviewAsStudent = useCallback(
    async (paper: Assessment): Promise<ClientAssessmentPayload> => {
      const res = await fetch("/api/assessments/preview-student", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assessment: paper }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Failed to initialize preview.");
      }
      const previewPayload = data.assessment as ClientAssessmentPayload;
      setActiveAssessment(previewPayload);
      return previewPayload;
    },
    []
  );

  const clearLocalWorkspace = useCallback(async () => {
    if (user) {
      const res = await fetch("/api/workspace", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "CLEAR" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || "Could not clear workspace data.");
      }
    }
    setEducatorAssessments([]);
    setStudentAssessments([]);
    setActiveAssessment(null);
    setResults([]);
    setPreviewResults([]);
    setMasteryProfile([]);
    setTutorHistory([]);
    setInProgressDrafts({});
    setPaperEditDrafts({});
    try {
      if (storageKey) window.sessionStorage.removeItem(storageKey);
    } catch {
      // Ignore storage errors
    }
  }, [storageKey, user]);

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      hydrated,
      role,
      setRole,
      health,
      refreshHealth,
      refreshFromServer,
      educatorAssessments,
      studentAssessments,
      activeAssessment,
      setActiveAssessment,
      results,
      previewResults,
      masteryProfile,
      tutorHistory,
      saveTutorMessages,
      studentEnrollments,
      teacherClassrooms,
      classroomsLoaded,
      refreshClassrooms,
      inProgressDrafts,
      saveInProgressDraft,
      paperEditDrafts,
      savePaperEditDraft,
      saveGeneratedAssessment,
      updateEducatorAssessment,
      recordEvaluationResult,
      startRetakeAssessment,
      abandonAssessment,
      startEducatorPreviewAsStudent,
      clearLocalWorkspace,
    }),
    [
      hydrated,
      role,
      setRole,
      health,
      refreshHealth,
      refreshFromServer,
      educatorAssessments,
      studentAssessments,
      activeAssessment,
      results,
      previewResults,
      masteryProfile,
      tutorHistory,
      saveTutorMessages,
      studentEnrollments,
      teacherClassrooms,
      classroomsLoaded,
      refreshClassrooms,
      inProgressDrafts,
      saveInProgressDraft,
      paperEditDrafts,
      savePaperEditDraft,
      saveGeneratedAssessment,
      updateEducatorAssessment,
      recordEvaluationResult,
      startRetakeAssessment,
      abandonAssessment,
      startEducatorPreviewAsStudent,
      clearLocalWorkspace,
    ]
  );

  return (
    <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used inside WorkspaceProvider");
  }
  return ctx;
}
