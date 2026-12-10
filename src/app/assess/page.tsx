"use client";

import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FilePlus2,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
  XOctagon,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import {
  BloomBadge,
  Button,
  Card,
  DifficultyBadge,
  Skeleton,
} from "@/components/ui/Primitives";
import { Modal } from "@/components/ui/Modal";
import {
  prepareAttachment,
  validateTotalSubmissionPayloadBytes,
} from "@/lib/assessments/attachment-validation";
import {
  formatUploadBytes,
  HANDWRITTEN_MIME_TYPES,
  OVERSIZED_REQUEST_MESSAGE,
  VERCEL_UPLOAD_LIMITS,
} from "@/lib/assessments/upload-policy";
import { mcqOptionLetter, mcqOptionText } from "@/lib/evaluation/mcq-display";
import type { StudentAnswerInput, UploadedMedia } from "@/lib/schemas";
import { cn, formatDuration } from "@/lib/utils";

/**
 * Isolated leaf timer component so 1-second clock ticks NEVER re-render the parent
 * assessment page or global WorkspaceContext.
 */
const AssessmentTimerBadge = memo(function AssessmentTimerBadge({
  durationMinutes,
  initialElapsedSeconds,
  paused,
  elapsedRef,
  timeoutFiredRef,
  onTimeout,
}: {
  durationMinutes: number;
  initialElapsedSeconds: number;
  paused: boolean;
  elapsedRef: React.MutableRefObject<number>;
  timeoutFiredRef: React.MutableRefObject<boolean>;
  onTimeout: () => void;
}) {
  const [visible, setVisible] = useState(true);
  const [elapsed, setElapsed] = useState(initialElapsedSeconds);

  useEffect(() => {
    setElapsed(initialElapsedSeconds);
    elapsedRef.current = initialElapsedSeconds;
  }, [initialElapsedSeconds, elapsedRef]);

  useEffect(() => {
    if (paused) return;
    const totalAllowed = durationMinutes * 60;
    const id = setInterval(() => {
      setElapsed((prev) => {
        const next = prev + 1;
        elapsedRef.current = next;
        if (
          totalAllowed > 0 &&
          next >= totalAllowed &&
          !timeoutFiredRef.current
        ) {
          timeoutFiredRef.current = true;
          onTimeout();
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [durationMinutes, paused, elapsedRef, timeoutFiredRef, onTimeout]);

  const remaining = Math.max(0, durationMinutes * 60 - elapsed);

  return (
    <button
      type="button"
      onClick={() => setVisible((v) => !v)}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-semibold transition-colors",
        visible && remaining < 120
          ? "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
          : "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
      )}
      title="Click to show or hide timer"
    >
      <Clock className="h-3.5 w-3.5" />
      <span>{visible ? formatDuration(remaining) : "Timer Hidden"}</span>
    </button>
  );
});

export default function InteractiveAssessmentPage() {
  const router = useRouter();
  const { toast } = useToast();
  const {
    activeAssessment,
    studentAssessments,
    results,
    masteryProfile,
    inProgressDrafts,
    saveInProgressDraft,
    recordEvaluationResult,
    saveGeneratedAssessment,
    abandonAssessment,
    health,
  } = useWorkspace();
  const uploadLimits = health?.uploadLimits ?? VERCEL_UPLOAD_LIMITS;

  const candidate =
    activeAssessment && activeAssessment.mode !== "educator"
      ? activeAssessment
      : studentAssessments[0] ?? null;

  const completedIds = new Set(results.map((r) => r.assessmentId));
  const assessment =
    candidate &&
    candidate.lifecycleStatus !== "completed" &&
    candidate.lifecycleStatus !== "abandoned" &&
    !completedIds.has(candidate.id)
      ? candidate
      : null;

  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [handwrittenImages, setHandwrittenImages] = useState<
    Record<string, UploadedMedia>
  >({});
  /** Inline per-question attachment validation errors — NEVER triggers Retry Evaluation */
  const [attachmentErrors, setAttachmentErrors] = useState<
    Record<string, string>
  >({});
  /** Server evaluation failure state — ONLY set when an explicit submission fails on the backend */
  const [evaluationFailureMessage, setEvaluationFailureMessage] = useState<
    string | null
  >(null);
  const [emptyStateError, setEmptyStateError] = useState<string | null>(null);
  const [submissionAttachmentError, setSubmissionAttachmentError] = useState<string | null>(null);
  const [processingQuestion, setProcessingQuestion] = useState<string | null>(null);
  const pendingUploadRef = useRef<AbortController | null>(null);
  const submitAfterUploadRef = useRef(false);

  const [initialElapsed, setInitialElapsed] = useState(0);
  const elapsedSecondsRef = useRef(0);
  const timeoutFiredRef = useRef(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [launchingAdaptive, setLaunchingAdaptive] = useState(false);

  const loadedAssessmentIdRef = useRef<string | null>(null);
  const markedInProgressRef = useRef<string | null>(null);

  // Hydrate saved in-progress answers & timer when assessment loads or changes
  useEffect(() => {
    if (!assessment) {
      loadedAssessmentIdRef.current = null;
      pendingUploadRef.current?.abort();
      pendingUploadRef.current = null;
      submitAfterUploadRef.current = false;
      return;
    }
    if (loadedAssessmentIdRef.current === assessment.id) return;
    loadedAssessmentIdRef.current = assessment.id;
    timeoutFiredRef.current = false;

    const draft = inProgressDrafts[assessment.id];
    if (draft) {
      setAnswers(draft.answers ?? {});
      setCurrentIndex(
        Math.min(
          Math.max(0, draft.currentIndex ?? 0),
          Math.max(0, assessment.questions.length - 1)
        )
      );
      setInitialElapsed(draft.elapsedSeconds ?? 0);
      elapsedSecondsRef.current = draft.elapsedSeconds ?? 0;
    } else {
      setAnswers({});
      setCurrentIndex(0);
      setInitialElapsed(0);
      elapsedSecondsRef.current = 0;
    }
    setHandwrittenImages({});
    setAttachmentErrors({});
    setSubmissionAttachmentError(null);
    pendingUploadRef.current?.abort();
    pendingUploadRef.current = null;
    submitAfterUploadRef.current = false;
    setProcessingQuestion(null);
    setEvaluationFailureMessage(
      assessment.lifecycleStatus === "evaluation_failed"
        ? assessment.lastEvaluationError ||
            "Previous grading request encountered a server error. Click Retry Evaluation to finish grading."
        : null
    );
    setConfirmOpen(false);
  }, [assessment, inProgressDrafts]);

  // Persist in-progress draft ONLY when answers or currentIndex change (not every second!)
  useEffect(() => {
    if (!assessment || submitting) return;
    saveInProgressDraft(assessment.id, {
      answers,
      currentIndex,
      elapsedSeconds: elapsedSecondsRef.current,
      updatedAt: new Date().toISOString(),
    });
  }, [assessment, answers, currentIndex, submitting, saveInProgressDraft]);

  // Also persist latest elapsedSeconds when navigating away / unmounting
  useEffect(() => {
    const activeId = assessment?.id;
    return () => {
      if (activeId && !submitting) {
        saveInProgressDraft(activeId, {
          answers,
          currentIndex,
          elapsedSeconds: elapsedSecondsRef.current,
          updatedAt: new Date().toISOString(),
        });
      }
    };
  }, [assessment?.id, answers, currentIndex, submitting, saveInProgressDraft]);

  const handleLaunchAdaptiveFromEmpty = async () => {
    setLaunchingAdaptive(true);
    setEmptyStateError(null);
    try {
      const latest = results[0];
      const res = await fetch("/api/adaptive/next", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previousAssessmentId: latest?.assessmentId,
          subject:
            latest?.subject ?? masteryProfile[0]?.subject ?? "General Studies",
          academicLevel: latest?.academicLevel ?? "Undergraduate",
          materialSummary: latest?.assessmentTitle,
          questionCount: 5,
          durationMinutes: 15,
          masteryProfile,
          avoidQuestionTexts: results
            .slice(0, 2)
            .flatMap((r) => r.unlockedQuestions.map((q) => q.questionText)),
        }),
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(data?.error || "Could not create adaptive session.");
      saveGeneratedAssessment(data.assessment);
      toast({
        title: "Adaptive practice session ready",
        description: "Questions calibrated to your weak concepts.",
        variant: "success",
      });
    } catch (err) {
      setEmptyStateError(
        err instanceof Error ? err.message : "Failed to start adaptive practice."
      );
    } finally {
      setLaunchingAdaptive(false);
    }
  };

  const submitAssessmentRef = useRef<() => Promise<void>>(async () => {});

  const serializeSubmission = useCallback((images: Record<string, UploadedMedia>) => {
    if (!assessment) return "";
    const formattedAnswers: StudentAnswerInput[] = assessment.questions.map(
      (q) => ({
        questionId: q.id,
        responseText: answers[q.id] ?? "",
        handwrittenImage: images[q.id],
      })
    );

    const sealedVault =
      "sealedGradingVault" in assessment ? assessment.sealedGradingVault : undefined;

    return JSON.stringify({
      assessmentId: assessment.id,
      sealedGradingVault: sealedVault,
      durationTakenSeconds: elapsedSecondsRef.current,
      answers: formattedAnswers,
      isPreview: Boolean(assessment.isPreview),
    });
  }, [assessment, answers]);
  const serializeSubmissionRef = useRef(serializeSubmission);
  serializeSubmissionRef.current = serializeSubmission;

  const handleSubmitAssessment = useCallback(async () => {
    if (!assessment || submitting || pendingUploadRef.current) return;
    setConfirmOpen(false);
    setEvaluationFailureMessage(null);
    setSubmissionAttachmentError(null);

    const serializedBody = serializeSubmission(handwrittenImages);
    const sizeCheck = validateTotalSubmissionPayloadBytes(serializedBody, uploadLimits.requestBytes);
    if (!sizeCheck.valid) {
      setSubmissionAttachmentError(sizeCheck.error);
      return;
    }
    setInitialElapsed(elapsedSecondsRef.current);
    setSubmitting(true);
    try {
      const res = await fetch("/api/assessments/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serializedBody,
      });

      if (res.status === 413) {
        setSubmissionAttachmentError(OVERSIZED_REQUEST_MESSAGE);
        setSubmitting(false);
        return;
      }
      const data = await res.json();
      if (res.status === 400 && data?.code === "INVALID_ATTACHMENT") {
        setSubmissionAttachmentError(data.error);
        setSubmitting(false);
        return;
      }

      if (
        res.status === 409 &&
        data?.code === "ALREADY_COMPLETED" &&
        data?.result
      ) {
        recordEvaluationResult(data.result);
        router.push(`/results?id=${encodeURIComponent(data.result.id)}`);
        return;
      }

      if (!res.ok) {
        throw new Error(
          data?.error ||
            "Server evaluation encountered an error. Your answers remain saved—click Retry Evaluation to try again."
        );
      }

      recordEvaluationResult(data.result);
      toast({
        title: "Assessment evaluated",
        description: `Score: ${data.result.percentage}% (${data.result.totalMarksAwarded}/${data.result.totalMaxMarks} marks)`,
        variant: "success",
      });
      router.push(`/results?id=${encodeURIComponent(data.result.id)}`);
    } catch (err) {
      setEvaluationFailureMessage(
        err instanceof Error
          ? err.message
          : "Evaluation failed on the server. Your answers are preserved—click Retry Evaluation."
      );
      setSubmitting(false);
    }
  }, [
    assessment,
    submitting,
    handwrittenImages,
    serializeSubmission,
    uploadLimits.requestBytes,
    recordEvaluationResult,
    router,
    toast,
  ]);

  submitAssessmentRef.current = handleSubmitAssessment;

  useEffect(() => {
    if (!processingQuestion && submitAfterUploadRef.current) {
      submitAfterUploadRef.current = false;
      void submitAssessmentRef.current();
    }
  }, [processingQuestion]);

  const handleLegitimateTimeout = useCallback(() => {
    if (pendingUploadRef.current) {
      submitAfterUploadRef.current = true;
      toast({
        title: "Assessment time elapsed",
        description: "Finishing the selected attachment before submitting.",
        variant: "info",
      });
      return;
    }
    toast({
      title: "Assessment time elapsed",
      description: "Submitting your saved answers automatically.",
      variant: "info",
    });
    void submitAssessmentRef.current();
  }, [toast]);

  if (!assessment) {
    return (
      <AppShell
        title="Active Assessment"
        subtitle="No assessment is currently in progress"
      >
        <Card className="p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
            <CheckCircle2 className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
            No Active Assessment in Progress
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            {results.length > 0
              ? "Your previous assessment has been evaluated and saved to Assessment History. Start a new diagnostic topic or launch adaptive practice targeting your weak concepts."
              : "Create an assessment from any topic, study notes, or PDF to start practicing with instant feedback and mastery tracking."}
          </p>

          {emptyStateError && (
            <p className="mt-3 text-xs text-rose-600 dark:text-rose-400">
              {emptyStateError}
            </p>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link href="/create">
              <Button variant="primary" size="lg">
                <FilePlus2 className="h-4 w-4" />
                <span>Create New Assessment</span>
              </Button>
            </Link>

            {masteryProfile.length > 0 && (
              <Button
                variant="teal"
                size="lg"
                onClick={handleLaunchAdaptiveFromEmpty}
                disabled={launchingAdaptive}
              >
                {launchingAdaptive ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                <span>Begin Adaptive Practice</span>
              </Button>
            )}

            {results.length > 0 && (
              <Link href="/history">
                <Button variant="outline" size="lg">
                  View Completed Results
                </Button>
              </Link>
            )}
          </div>
        </Card>
      </AppShell>
    );
  }

  const questions = assessment.questions;
  const currentQuestion = questions[currentIndex] ?? questions[0]!;

  const notifyServerInProgress = () => {
    if (
      !assessment.isPreview &&
      markedInProgressRef.current !== assessment.id &&
      assessment.lifecycleStatus === "ready"
    ) {
      markedInProgressRef.current = assessment.id;
      fetch("/api/assessments/abandon", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assessmentId: assessment.id,
          status: "in_progress",
        }),
      }).catch(() => {});
    }
  };

  const isQuestionAnswered = (qId: string) =>
    Boolean(
      (answers[qId] && answers[qId]!.trim().length > 0) ||
        handwrittenImages[qId]
    );

  const answeredCount = questions.filter((q) => isQuestionAnswered(q.id)).length;
  const unansweredCount = questions.length - answeredCount;
  const currentAttachmentError = attachmentErrors[currentQuestion.id] ?? null;

  /**
   * Validates selected attachment immediately BEFORE entering assessment state.
   * Rejects unsupported files inline without altering answers, timer, or triggering submission.
   */
  const handleHandwrittenUpload = async (
    qId: string,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    // Always reset the file input element so re-selecting or replacing works cleanly
    e.target.value = "";
    if (!file || pendingUploadRef.current || submitting) return;
    const upload = new AbortController();
    pendingUploadRef.current = upload;
    setProcessingQuestion(qId);

    setAttachmentErrors((prev) => {
      const copy = { ...prev };
      delete copy[qId];
      return copy;
    });

    try {
      const prepared = await prepareAttachment(file, "handwritten", uploadLimits);
      if (upload.signal.aborted) return;
      const updatedImages = { ...handwrittenImages, [qId]: prepared };
      const sizeCheck = validateTotalSubmissionPayloadBytes(
        serializeSubmissionRef.current(updatedImages),
        uploadLimits.requestBytes
      );
      if (!sizeCheck.valid) throw new Error(sizeCheck.error);
      setHandwrittenImages(updatedImages);
      setSubmissionAttachmentError(null);
      notifyServerInProgress();
    } catch (err) {
      if (upload.signal.aborted) return;
      submitAfterUploadRef.current = false;
      setAttachmentErrors((prev) => ({
        ...prev,
        [qId]: err instanceof Error ? err.message : "Could not read the selected image.",
      }));
    } finally {
      if (pendingUploadRef.current === upload) {
        pendingUploadRef.current = null;
        setProcessingQuestion(null);
      }
    }
  };

  if (submitting) {
    return (
      <AppShell
        title="Evaluating Your Responses"
        subtitle="Grading answers against marking criteria and updating your learning progress"
      >
        <Card className="p-8">
          <div className="flex flex-col items-center text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-teal-500/15 text-teal-600 dark:text-teal-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
              Evaluating Objective & Written Answers
            </h2>
            <p className="mt-1 max-w-lg text-sm text-slate-600 dark:text-slate-400">
              Checking objective selections, awarding partial credit on written and
              diagram answers, identifying misconceptions, and building your revision
              plan...
            </p>
          </div>
          <div className="mt-8 space-y-4">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell
      title={assessment.title}
      subtitle={`${assessment.subject}${
        assessment.attemptNumber && assessment.attemptNumber > 1
          ? ` · Attempt #${assessment.attemptNumber}`
          : ""
      } · ${answeredCount}/${questions.length} Answered · ${assessment.totalMarks} Marks`}
      actions={
        <div className="flex items-center gap-2">
          <AssessmentTimerBadge
            durationMinutes={assessment.durationMinutes}
            initialElapsedSeconds={initialElapsed}
            paused={submitting}
            elapsedRef={elapsedSecondsRef}
            timeoutFiredRef={timeoutFiredRef}
            onTimeout={handleLegitimateTimeout}
          />

          <Button variant="teal" size="sm" disabled={Boolean(processingQuestion)} onClick={() => setConfirmOpen(true)}>
            <Send className="h-3.5 w-3.5" />
            <span>Submit Assessment</span>
          </Button>
        </div>
      }
    >
      {/* Educator Preview Banner */}
      {assessment.isPreview && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-xs text-indigo-900 dark:border-indigo-800/70 dark:bg-indigo-950/40 dark:text-indigo-200">
          <div className="flex items-center gap-2 font-semibold">
            <Eye className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <span>
              Educator Preview Mode — Test-taking this paper will not modify your educator role or real student mastery records.
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              abandonAssessment(assessment.id);
              router.push("/paper-editor");
            }}
          >
            Exit Preview
          </Button>
        </div>
      )}

      {/* Adaptive Context Rationale Banner */}
      {assessment.mode === "adaptive" && assessment.adaptiveRationale && (
        <div className="mb-6 rounded-xl border border-teal-200 bg-teal-50/70 p-4 text-xs text-teal-900 dark:border-teal-800/70 dark:bg-teal-950/40 dark:text-teal-200">
          <div className="flex items-center gap-2 font-semibold">
            <Sparkles className="h-4 w-4 text-teal-600 dark:text-teal-400" />
            <span>Personalized Follow-Up Practice</span>
          </div>
          <p className="mt-1 leading-relaxed">{assessment.adaptiveRationale}</p>
        </div>
      )}

      {processingQuestion && <p role="status" className="mb-4 text-xs">Preparing answer image…</p>}
      {submissionAttachmentError && (
        <p role="alert" className="mb-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200">
          {submissionAttachmentError}
        </p>
      )}

      {/* Server evaluation failure */}
      {evaluationFailureMessage && (
        <div
          role="alert"
          className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{evaluationFailureMessage}</span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleSubmitAssessment}
            disabled={submitting || Boolean(processingQuestion)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry Evaluation</span>
          </Button>
        </div>
      )}

      {/* Progress Bar */}
      <div className="mb-6">
        <div className="mb-1.5 flex justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
          <span>Completion Progress (Auto-Saved)</span>
          <span className="font-mono">
            {answeredCount} of {questions.length} answered (
            {Math.round((answeredCount / questions.length) * 100)}%)
          </span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
          <div
            className="h-full rounded-full bg-indigo-600 transition-all duration-300 dark:bg-teal-500"
            style={{ width: `${(answeredCount / questions.length) * 100}%` }}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Main Question Card */}
        <div className="min-w-0 lg:col-span-9">
          <Card className="p-4 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-indigo-600 px-2.5 py-1 font-mono text-xs font-bold text-white">
                  Question {currentIndex + 1} of {questions.length}
                </span>
                <BloomBadge level={currentQuestion.bloomLevel} />
                <DifficultyBadge difficulty={currentQuestion.difficulty} />
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {currentQuestion.concept}
                </span>
              </div>
              <span className="font-mono text-xs font-semibold text-slate-700 dark:text-slate-300">
                {currentQuestion.maxMarks}{" "}
                {currentQuestion.maxMarks === 1 ? "Mark" : "Marks"}
              </span>
            </div>

            <h2 className="mt-5 text-base font-medium leading-relaxed text-slate-900 dark:text-white sm:text-lg">
              {currentQuestion.questionText}
            </h2>

            {currentQuestion.sourceReference && (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                Source Reference: {currentQuestion.sourceReference}
              </p>
            )}

            {/* Answer Input Area */}
            <div className="mt-6">
              {(currentQuestion.type === "mcq" ||
                currentQuestion.type === "true_false") &&
              currentQuestion.options &&
              currentQuestion.options.length > 0 ? (
                <div className="space-y-2.5" role="radiogroup">
                  {currentQuestion.options.map((opt, idx) => {
                    const selected = answers[currentQuestion.id] === opt;
                    return (
                      <button
                        key={idx}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => {
                          notifyServerInProgress();
                          setAnswers((prev) => ({
                            ...prev,
                            [currentQuestion.id]: opt,
                          }));
                        }}
                        className={cn(
                          "flex w-full items-center gap-3 rounded-xl border p-4 text-left text-sm transition-all",
                          selected
                            ? "border-indigo-600 bg-indigo-50/80 font-medium text-indigo-950 ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-white"
                            : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-700"
                        )}
                      >
                        <span
                          className={cn(
                            "flex h-6 w-6 shrink-0 items-center justify-center rounded-full border font-mono text-xs font-bold",
                            selected
                              ? "border-indigo-600 bg-indigo-600 text-white dark:border-indigo-400 dark:bg-indigo-500"
                              : "border-slate-300 text-slate-500 dark:border-slate-600 dark:text-slate-400"
                          )}
                        >
                          {currentQuestion.type === "mcq" ? mcqOptionLetter(idx) : String.fromCharCode(65 + idx)}
                        </span>
                        <span className="min-w-0 break-words leading-relaxed">
                          {currentQuestion.type === "mcq" ? mcqOptionText(opt, idx) : opt}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label
                      htmlFor={`ans-${currentQuestion.id}`}
                      className="block text-xs font-semibold text-slate-600 dark:text-slate-400"
                    >
                      Your Written Answer (Partial marks awarded for correct steps)
                    </label>
                    <textarea
                      id={`ans-${currentQuestion.id}`}
                      rows={currentQuestion.type === "long_answer" ? 8 : 5}
                      value={answers[currentQuestion.id] ?? ""}
                      onChange={(e) => {
                        notifyServerInProgress();
                        setAnswers((prev) => ({
                          ...prev,
                          [currentQuestion.id]: e.target.value,
                        }));
                      }}
                      placeholder="Write your explanation, derivation, or step-by-step reasoning here..."
                      className="mt-2 w-full rounded-xl border border-slate-300 bg-white p-4 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>

                  {/* Multimodal Handwritten / Diagram Attachment with Inline Validation */}
                  <div className="space-y-2.5">
                    <div
                      className={cn(
                        "rounded-xl border border-dashed p-3.5 transition-colors",
                        currentAttachmentError
                          ? "border-rose-300 bg-rose-50/40 dark:border-rose-800/80 dark:bg-rose-950/20"
                          : "border-slate-300 bg-slate-50/60 dark:border-slate-700 dark:bg-slate-950/40"
                      )}
                    >
                      {!handwrittenImages[currentQuestion.id] ? (
                        <label className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-3 rounded-md text-xs focus-within:ring-2 focus-within:ring-indigo-500">
                          <div className="flex items-center gap-2.5 text-slate-600 dark:text-slate-400">
                            <Camera className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
                            <span>
                              <strong>Optional Photo / Diagram:</strong> Attach
                              handwritten workings or a sketched diagram
                              (PNG, JPEG, or WebP · {formatUploadBytes(uploadLimits.handwrittenBytes)} per attached image)
                            </span>
                          </div>
                          <span className="shrink-0 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                            Select Image
                          </span>
                          <input
                            type="file"
                            accept={HANDWRITTEN_MIME_TYPES.join(",")}
                            disabled={Boolean(processingQuestion)}
                            onChange={(e) =>
                              handleHandwrittenUpload(currentQuestion.id, e)
                            }
                            className="sr-only"
                          />
                        </label>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                          <div className="flex min-w-0 items-center gap-2 text-teal-700 dark:text-teal-300">
                            <CheckCircle2 className="h-4 w-4 shrink-0" />
                            <span className="break-all font-semibold">
                              Attached:{" "}
                              {handwrittenImages[currentQuestion.id]?.fileName}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-3">
                            <label className="inline-flex min-h-11 cursor-pointer items-center rounded-md font-medium text-indigo-600 hover:underline focus-within:ring-2 focus-within:ring-indigo-500 dark:text-indigo-400">
                              <span>Replace Image</span>
                              <input
                                type="file"
                                accept={HANDWRITTEN_MIME_TYPES.join(",")}
                                disabled={Boolean(processingQuestion)}
                                onChange={(e) =>
                                  handleHandwrittenUpload(
                                    currentQuestion.id,
                                    e
                                  )
                                }
                                className="sr-only"
                              />
                            </label>
                            <button
                              type="button"
                              disabled={Boolean(processingQuestion)}
                              onClick={() => {
                                setHandwrittenImages((prev) => {
                                  const copy = { ...prev };
                                  delete copy[currentQuestion.id];
                                  return copy;
                                });
                                setSubmissionAttachmentError(null);
                                setAttachmentErrors((prev) => {
                                  const copy = { ...prev };
                                  delete copy[currentQuestion.id];
                                  return copy;
                                });
                              }}
                              className="inline-flex min-h-11 items-center gap-1 font-medium text-rose-600 hover:underline dark:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Remove</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Inline Attachment Validation Error (No Retry Evaluation button!) */}
                    {currentAttachmentError && (
                      <div
                        role="alert"
                        className="flex items-start justify-between gap-2.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-200"
                      >
                        <div className="flex items-start gap-2">
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                          <span>{currentAttachmentError}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setAttachmentErrors((prev) => {
                              const copy = { ...prev };
                              delete copy[currentQuestion.id];
                              return copy;
                            })
                          }
                          className="rounded p-0.5 text-rose-500 hover:text-rose-800 dark:hover:text-rose-100"
                          aria-label="Dismiss attachment warning"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Prev / Next Navigation Footer */}
            <div className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-5 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                disabled={currentIndex === 0}
                onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Previous</span>
              </Button>

              {currentIndex < questions.length - 1 ? (
                <Button
                  type="button"
                  variant="primary"
                  onClick={() =>
                    setCurrentIndex((i) => Math.min(questions.length - 1, i + 1))
                  }
                >
                  <span>Next Question</span>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="teal"
                  disabled={Boolean(processingQuestion)}
                  onClick={() => setConfirmOpen(true)}
                >
                  <Send className="h-4 w-4" />
                  <span>Review & Submit</span>
                </Button>
              )}
            </div>
          </Card>
        </div>

        {/* Question Palette Sidebar */}
        <div className="min-w-0 space-y-4 lg:col-span-3">
          <Card className="p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Question Navigator
            </h3>
            <div className="mt-3 grid grid-cols-5 gap-2">
              {questions.map((q, idx) => {
                const answered = isQuestionAnswered(q.id);
                const active = idx === currentIndex;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setCurrentIndex(idx)}
                    className={cn(
                      "flex min-h-11 items-center justify-center rounded-lg border font-mono text-xs font-semibold transition-all lg:min-h-9",
                      active
                        ? "border-indigo-600 bg-indigo-600 text-white ring-2 ring-indigo-500/30"
                        : answered
                        ? "border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-300"
                        : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400"
                    )}
                    aria-label={`Go to question ${idx + 1}`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>

            <div className="mt-5 space-y-2 border-t border-slate-200 pt-4 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400">
              <div className="flex items-center justify-between">
                <span>Answered</span>
                <span className="font-mono font-semibold text-teal-600 dark:text-teal-400">
                  {answeredCount}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Unanswered</span>
                <span className="font-mono font-semibold text-amber-600 dark:text-amber-400">
                  {unansweredCount}
                </span>
              </div>
            </div>

            <div className="mt-4 border-t border-slate-200 pt-4 dark:border-slate-800">
              <button
                type="button"
                onClick={async () => {
                  await abandonAssessment(assessment.id);
                  toast({
                    title: "Assessment session discarded",
                    description: "Removed from active assessments.",
                  });
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400"
              >
                <XOctagon className="h-3.5 w-3.5" />
                <span>Abandon Session</span>
              </button>
            </div>
          </Card>
        </div>
      </div>

      {/* Submission Confirmation Modal */}
      {confirmOpen && (
        <Modal
          aria-labelledby="assessment-submit-title"
          onClose={() => setConfirmOpen(false)}
          className="rounded-xl bg-transparent"
        >
          <Card className="w-full p-4 shadow-xl sm:p-6">
            <h3 id="assessment-submit-title" className="text-lg font-bold text-slate-900 dark:text-white">
              Submit Assessment for Evaluation?
            </h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              You have answered{" "}
              <strong className="font-mono">
                {answeredCount} of {questions.length}
              </strong>{" "}
              questions. Once submitted, this attempt is locked and graded.
              {unansweredCount > 0 && (
                <span className="mt-1.5 block text-amber-600 dark:text-amber-400">
                  Note: {unansweredCount} unanswered question(s) will receive 0
                  marks and be included in your study recommendations.
                </span>
              )}
            </p>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Gemini may process written answers, attached images, and assessment context for grading and feedback. Remove personal, confidential, or sensitive information before submitting.
            </p>
            <div className="mt-6 flex flex-wrap justify-end gap-2.5">
              <Button variant="outline" onClick={() => setConfirmOpen(false)} data-dialog-initial-focus>
                Continue Answering
              </Button>
              <Button
                variant="teal"
                onClick={handleSubmitAssessment}
                disabled={submitting || Boolean(processingQuestion)}
              >
                <Send className="h-4 w-4" />
                <span>Confirm & Submit</span>
              </Button>
            </div>
          </Card>
        </Modal>
      )}
    </AppShell>
  );
}
