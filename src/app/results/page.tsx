"use client";

import React, { Suspense, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BookOpenCheck,
  BrainCircuit,
  CheckCircle2,
  Clock,
  Compass,
  Eye,
  HelpCircle,
  Loader2,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Sparkles,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { McqResultAnswers } from "@/components/assessment/McqResultAnswers";
import { AppShell } from "@/components/layout/AppShell";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import {
  ActionDecisionBadge,
  BloomBadge,
  Button,
  Card,
  DifficultyBadge,
  MasteryBadge,
  Skeleton,
} from "@/components/ui/Primitives";
import { cn, formatDuration } from "@/lib/utils";

const MetricBarChart = dynamic(
  () =>
    import("@/components/charts/AnalyticsCharts").then(
      (mod) => mod.MetricBarChart
    ),
  { ssr: false, loading: () => <Skeleton className="h-56 w-full" /> }
);

function ResultsViewContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const {
    results,
    previewResults,
    masteryProfile,
    saveGeneratedAssessment,
    startRetakeAssessment,
  } = useWorkspace();

  const allResults = [...previewResults, ...results];
  const requestedId = searchParams.get("id");
  const result =
    (requestedId ? allResults.find((r) => r.id === requestedId) : results[0]) ??
    results[0] ??
    previewResults[0] ??
    null;

  const [generatingAdaptive, setGeneratingAdaptive] = useState(false);
  const [retaking, setRetaking] = useState(false);
  const [adaptiveError, setAdaptiveError] = useState<string | null>(null);

  if (!result) {
    return (
      <AppShell
        title="Assessment Results & Feedback"
        subtitle="Detailed answer explanations, learning gaps, and personalized study recommendations"
      >
        <Card className="p-10 text-center">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
            No Completed Assessment Results Yet
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600 dark:text-slate-400">
            Complete an interactive assessment to view question-by-question feedback,
            concept mastery updates, and your personalized study plan.
          </p>
          <div className="mt-6">
            <Link href="/create">
              <Button variant="primary">Start Practice Assessment</Button>
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  const parentResult = result.parentAssessmentId
    ? results.find((r) => r.assessmentId === result.parentAssessmentId)
    : null;

  const handleGenerateAdaptiveFollowUp = async () => {
    setGeneratingAdaptive(true);
    setAdaptiveError(null);
    try {
      const avoidQuestions = results
        .slice(0, 3)
        .flatMap((r) => r.unlockedQuestions.map((q) => q.questionText));

      const res = await fetch("/api/adaptive/next", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previousAssessmentId: result.assessmentId,
          subject: result.subject,
          academicLevel: result.academicLevel || "Undergraduate",
          materialSummary: result.assessmentTitle,
          questionCount: 5,
          durationMinutes: 15,
          masteryProfile:
            result.updatedMasteryProfile.length > 0
              ? result.updatedMasteryProfile
              : masteryProfile,
          avoidQuestionTexts: avoidQuestions,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Failed to generate adaptive follow-up.");
      }

      saveGeneratedAssessment(data.assessment);
      toast({
        title: "Adaptive follow-up created",
        description: "New practice questions targeting your weak concepts are ready.",
        variant: "success",
      });
      router.push("/assess");
    } catch (err) {
      setAdaptiveError(
        err instanceof Error
          ? err.message
          : "Unable to generate adaptive follow-up right now."
      );
      setGeneratingAdaptive(false);
    }
  };

  const handleRetake = async () => {
    setRetaking(true);
    setAdaptiveError(null);
    try {
      const nextAttempt = await startRetakeAssessment(result.assessmentId);
      toast({
        title: `Started Attempt #${nextAttempt.attemptNumber ?? 2}`,
        description: "Previous results remain preserved in Assessment History.",
        variant: "success",
      });
      router.push("/assess");
    } catch (err) {
      setAdaptiveError(
        err instanceof Error ? err.message : "Could not create retake attempt."
      );
      setRetaking(false);
    }
  };

  return (
    <AppShell
      title="Assessment Results & Study Plan"
      subtitle={`${result.assessmentTitle}${
        result.attemptNumber && result.attemptNumber > 1
          ? ` (Attempt #${result.attemptNumber})`
          : ""
      } · Completed ${new Date(result.submittedAt).toLocaleString()}`}
      actions={
        <div className="flex items-center gap-2">
          {!result.isPreview && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleRetake}
              disabled={retaking}
            >
              {retaking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
              <span>Retake Assessment</span>
            </Button>
          )}
          <Button
            variant="teal"
            size="sm"
            onClick={handleGenerateAdaptiveFollowUp}
            disabled={generatingAdaptive}
          >
            {generatingAdaptive ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            <span>
              {generatingAdaptive
                ? "Building Practice Set..."
                : "Next Adaptive Assessment"}
            </span>
          </Button>
        </div>
      }
    >
      {result.isPreview && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-xs text-indigo-900 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-200">
          <div className="flex items-center gap-2 font-semibold">
            <Eye className="h-4 w-4 text-indigo-500" />
            <span>
              Educator Preview Result — This test run was isolated from real student mastery records.
            </span>
          </div>
          <Link href="/paper-editor">
            <Button variant="outline" size="sm">
              Return to Paper Editor
            </Button>
          </Link>
        </div>
      )}

      {adaptiveError && (
        <div className="mb-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200">
          {adaptiveError}
        </div>
      )}

      {parentResult && (
        <Card className="mb-6 border-teal-300 bg-teal-50/50 p-5 dark:border-teal-800 dark:bg-teal-950/30">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-teal-600 text-white">
                <TrendingUp className="h-5 w-5" />
              </div>
              <div>
                <span className="text-xs font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-300">
                  Progress Comparison
                </span>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Previous Score ({parentResult.percentage}%) → Current Score (
                  {result.percentage}%)
                </h2>
              </div>
            </div>
            <div className="font-mono text-lg font-bold text-teal-700 dark:text-teal-300">
              {result.percentage - parentResult.percentage >= 0 ? "+" : ""}
              {(result.percentage - parentResult.percentage).toFixed(1)}% Change
            </div>
          </div>
        </Card>
      )}

      {/* Executive Score & Adaptive Decision Hero */}
      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="p-6 lg:col-span-5">
          <span className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            Overall Score
          </span>
          <div className="mt-3 flex items-baseline gap-3">
            <span className="font-mono text-4xl font-bold text-slate-900 dark:text-white">
              {result.percentage}%
            </span>
            <span className="font-mono text-sm font-semibold text-slate-500 dark:text-slate-400">
              ({result.totalMarksAwarded} / {result.totalMaxMarks} Marks)
            </span>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" />
              Time: {formatDuration(result.durationTakenSeconds)}
            </span>
            <span>·</span>
            <span>
              {result.evaluations.filter((e) => e.correctness === "correct").length}{" "}
              Correct
            </span>
            <span>·</span>
            <span>
              {result.evaluations.filter((e) => e.correctness === "partial").length}{" "}
              Partial
            </span>
            <span>·</span>
            <span>
              {
                result.evaluations.filter(
                  (e) =>
                    e.correctness === "incorrect" ||
                    e.correctness === "unanswered"
                ).length
              }{" "}
              Needs Review
            </span>
          </div>

          <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-800">
            <ActionDecisionBadge action={result.overallDecision} />
            <p className="mt-2.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {result.overallDecisionRationale}
            </p>
          </div>
        </Card>

        {/* Adaptive Next-Step Launchpad Card */}
        <Card className="flex flex-col justify-between border-indigo-200/90 bg-indigo-50/40 p-6 dark:border-indigo-900/60 dark:bg-indigo-950/25 lg:col-span-7">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-400">
              <BrainCircuit className="h-4 w-4" />
              <span>Personalized Next Step</span>
            </div>
            <h2 className="mt-1.5 text-lg font-bold text-slate-900 dark:text-white">
              Keep Building Mastery on Your Weak Concepts
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              From your submitted answers, UniTest updated{" "}
              <strong>{result.conceptDeltas.length} topic scores</strong> and spotted{" "}
              <strong>
                {result.misconceptionsSummary.length} key misconception(s)
              </strong>
              . Generate a targeted follow-up practice set focused directly on the areas
              you missed, or start a fresh retake of this paper.
            </p>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button
              variant="teal"
              size="lg"
              onClick={handleGenerateAdaptiveFollowUp}
              disabled={generatingAdaptive}
            >
              {generatingAdaptive ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              <span>
                {generatingAdaptive
                  ? "Generating Targeted Practice..."
                  : "Launch Adaptive Follow-Up"}
              </span>
              <ArrowRight className="h-4 w-4" />
            </Button>

            <Link href="/tutor">
              <Button variant="outline" size="lg">
                <MessageSquareText className="h-4 w-4" />
                <span>Review Mistakes with AI Tutor</span>
              </Button>
            </Link>

            <Link href="/roadmap">
              <Button variant="ghost" size="lg">
                <Compass className="h-4 w-4" />
                <span>Study Roadmap</span>
              </Button>
            </Link>
          </div>
        </Card>
      </div>

      {/* Concept Mastery Updates */}
      <Card className="mt-6 p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Topic Mastery Updates
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              How this session updated your mastery on each concept
            </p>
          </div>
          <Link
            href="/mastery"
            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
          >
            <span>All Topics</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {result.conceptDeltas.map((cd) => {
            const delta = cd.before !== null ? cd.after - cd.before : null;
            return (
              <div
                key={cd.concept}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-900/70"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {cd.topic}
                    </div>
                    <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-white">
                      {cd.concept}
                    </div>
                  </div>
                  <MasteryBadge status={cd.status} score={cd.after} />
                </div>

                <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      cd.status === "mastered"
                        ? "bg-emerald-500"
                        : cd.status === "proficient"
                        ? "bg-sky-500"
                        : cd.status === "developing"
                        ? "bg-amber-500"
                        : "bg-rose-500"
                    )}
                    style={{ width: `${cd.after}%` }}
                  />
                </div>

                <div className="mt-2 flex items-center justify-between font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  <span>
                    {cd.before === null ? "First Practice" : `Before: ${cd.before}%`}
                  </span>
                  {delta !== null && (
                    <span
                      className={cn(
                        "font-semibold",
                        delta >= 0
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      )}
                    >
                      {delta >= 0 ? `+${delta}%` : `${delta}%`}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Bloom's Taxonomy & Difficulty Breakdown Charts */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card className="p-6">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Thinking Skill Accuracy (Bloom&apos;s Levels)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Percentage of marks earned at each cognitive level
          </p>
          <div className="mt-4">
            <MetricBarChart
              data={result.bloomBreakdown}
              xKey="bloomLevel"
              yKey="percentage"
              color="#4f46e5"
            />
          </div>
        </Card>

        <Card className="p-6">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Difficulty-Wise Performance (%)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Accuracy across Easy, Medium, and Hard questions
          </p>
          <div className="mt-4">
            <MetricBarChart
              data={result.difficultyBreakdown}
              xKey="difficulty"
              yKey="percentage"
              color="#0d9488"
            />
          </div>
        </Card>
      </div>

      {/* Strengths, Knowledge Gaps & Misconceptions */}
      <div className="mt-6 grid gap-6 md:grid-cols-3">
        <Card className="p-5">
          <div className="flex items-center gap-2 text-sm font-bold text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="h-4 w-4" />
            <span>What You Did Well</span>
          </div>
          {result.strengths.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              Complete high-scoring items to build verified concept strengths.
            </p>
          ) : (
            <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              {result.strengths.map((s, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                  <span>{s}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-700 dark:text-amber-400">
            <AlertTriangle className="h-4 w-4" />
            <span>Concepts to Strengthen</span>
          </div>
          {result.weaknesses.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              No major concept weaknesses detected in this session.
            </p>
          ) : (
            <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              {result.weaknesses.map((w, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <div className="flex items-center gap-2 text-sm font-bold text-rose-700 dark:text-rose-400">
            <HelpCircle className="h-4 w-4" />
            <span>Misconceptions Spotted</span>
          </div>
          {result.misconceptionsSummary.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              No conceptual misconceptions flagged in your submitted answers.
            </p>
          ) : (
            <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              {result.misconceptionsSummary.map((m, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
                  <span>{m}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* Personalized Revision Plan */}
      {result.revisionPlan.length > 0 && (
        <Card className="mt-6 p-6">
          <div className="flex items-center gap-2">
            <BookOpenCheck className="h-5 w-5 text-teal-600 dark:text-teal-400" />
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Personalized Study Plan
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Targeted revision activities based directly on your answers
              </p>
            </div>
          </div>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {result.revisionPlan.map((act) => (
              <div
                key={act.id}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/70"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={cn(
                      "rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase",
                      act.priority === "high"
                        ? "bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300"
                        : act.priority === "medium"
                        ? "bg-amber-100 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300"
                        : "bg-teal-100 text-teal-700 dark:bg-teal-950/70 dark:text-teal-300"
                    )}
                  >
                    {act.priority} priority · ~{act.estimatedMinutes} min
                  </span>
                  <BloomBadge level={act.targetBloomNext} />
                </div>

                <h3 className="mt-2 text-sm font-bold text-slate-900 dark:text-white">
                  {act.activityTitle}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  {act.studyGuidance}
                </p>
                <div className="mt-3 rounded-lg border border-indigo-200/60 bg-indigo-50/50 p-2.5 text-[11px] leading-relaxed text-indigo-900 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-200">
                  <strong>Why recommended:</strong> {act.whyRecommended}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Question-by-Question Detailed Rubric Breakdown */}
      <div className="mt-6 space-y-4">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          Question-by-Question Feedback & Explanations
        </h2>

        {result.evaluations.map((ev, index) => {
          const fullQ = result.unlockedQuestions.find(
            (q) => q.id === ev.questionId
          );
          return (
            <Card key={ev.questionId} className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-slate-900 px-2.5 py-0.5 font-mono text-xs font-bold text-white dark:bg-slate-800">
                    Q{index + 1}
                  </span>
                  {ev.correctness === "correct" && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Correct
                    </span>
                  )}
                  {ev.correctness === "partial" && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5" /> Partial Credit
                    </span>
                  )}
                  {(ev.correctness === "incorrect" ||
                    ev.correctness === "unanswered") && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                      <XCircle className="h-3.5 w-3.5" />{" "}
                      {ev.correctness === "unanswered" ? "Unanswered" : "Incorrect"}
                    </span>
                  )}
                  <BloomBadge level={ev.bloomLevel} />
                  <DifficultyBadge difficulty={ev.difficulty} />
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {ev.relevantConcept}
                  </span>
                </div>

                <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                  {ev.marksAwarded} / {ev.maxMarks} Marks
                </span>
              </div>

              <p className="mt-3 text-sm font-medium leading-relaxed text-slate-900 dark:text-white">
                {fullQ?.questionText}
              </p>

              {fullQ?.type === "mcq" ? (
                <McqResultAnswers question={fullQ} evaluation={ev} />
              ) : (
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/60">
                    <span className="font-semibold text-slate-500 dark:text-slate-400">
                      Your Answer:
                    </span>
                    <p className="mt-1 leading-relaxed text-slate-900 dark:text-slate-200">
                      {ev.studentResponse || "(No answer submitted)"}
                    </p>
                    {ev.handwrittenTranscription && (
                      <p className="mt-1.5 border-t border-slate-200 pt-1.5 text-[11px] text-teal-700 dark:border-slate-800 dark:text-teal-300">
                        <strong>Handwritten / Diagram Readout:</strong>{" "}
                        {ev.handwrittenTranscription}
                      </p>
                    )}
                  </div>

                  <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/50 p-3 text-xs dark:border-emerald-900/60 dark:bg-emerald-950/30">
                    <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                      Model Answer:
                    </span>
                    <p className="mt-1 leading-relaxed text-slate-800 dark:text-slate-200">
                      {fullQ?.expectedAnswer ?? fullQ?.correctAnswer}
                    </p>
                  </div>
                </div>
              )}

              <div className="mt-3 space-y-2 rounded-lg border border-slate-200/80 bg-white p-3.5 text-xs leading-relaxed dark:border-slate-800 dark:bg-slate-900/60">
                <p className="text-slate-700 dark:text-slate-200">
                  <strong>Feedback:</strong> {ev.constructiveFeedback}
                </p>
                <p className="text-slate-600 dark:text-slate-400">
                  <strong>Explanation:</strong> {ev.explanation}
                </p>
                {ev.identifiedMisconception && (
                  <p className="text-rose-700 dark:text-rose-300">
                    <strong>Misconception Spotted:</strong>{" "}
                    {ev.identifiedMisconception}
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-teal-700 dark:text-teal-300">
                    <strong>Study Tip:</strong> {ev.recommendedRevision}
                  </span>
                  {ev.correctness !== "correct" && (
                    <Link
                      href={`/tutor?concept=${encodeURIComponent(
                        ev.relevantConcept
                      )}`}
                      className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      <MessageSquareText className="h-3.5 w-3.5" />
                      <span>Ask AI Tutor About This</span>
                    </Link>
                  )}
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </AppShell>
  );
}

export default function ResultsPage() {
  return (
    <Suspense
      fallback={
        <AppShell title="Assessment Results">
          <Skeleton className="h-96 w-full" />
        </AppShell>
      }
    >
      <ResultsViewContent />
    </Suspense>
  );
}
