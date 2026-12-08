"use client";

import React, { useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Award,
  BarChart3,
  BookOpen,
  BrainCircuit,
  Compass,
  FilePlus2,
  Loader2,
  MessageSquareText,
  PlayCircle,
  Sparkles,
  Target,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { StudentAssignedAssessments } from "@/components/exams/StudentAssignedAssessments";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import { PwaDashboardBanner } from "@/components/pwa/PwaProvider";
import {
  Button,
  Card,
  MasteryBadge,
  Skeleton,
} from "@/components/ui/Primitives";

const PerformanceTrendChart = dynamic(
  () =>
    import("@/components/charts/AnalyticsCharts").then(
      (mod) => mod.PerformanceTrendChart
    ),
  { ssr: false, loading: () => <Skeleton className="h-60 w-full" /> }
);

export default function StudentDashboardPage() {
  const router = useRouter();
  const {
    results,
    masteryProfile,
    activeAssessment,
    saveGeneratedAssessment,
  } = useWorkspace();

  const [launchingAdaptive, setLaunchingAdaptive] = useState(false);

  const completedIds = new Set(results.map((r) => r.assessmentId));
  const resumableAssessment =
    activeAssessment &&
    activeAssessment.mode !== "educator" &&
    !activeAssessment.isPreview &&
    activeAssessment.lifecycleStatus !== "completed" &&
    activeAssessment.lifecycleStatus !== "abandoned" &&
    !completedIds.has(activeAssessment.id)
      ? activeAssessment
      : null;

  const completedCount = results.length;
  const averageScore =
    completedCount > 0
      ? Math.round(results.reduce((s, r) => s + r.percentage, 0) / completedCount)
      : null;

  const assessedConcepts = masteryProfile.filter((m) => m.status !== "unassessed");
  const strongConceptsCount = masteryProfile.filter(
    (m) => m.status === "mastered" || m.status === "proficient"
  ).length;
  const weakConcepts = masteryProfile.filter(
    (m) => m.status === "critical" || m.status === "developing"
  );

  const trendData = [...results]
    .reverse()
    .map((r, idx) => ({
      attempt: `#${idx + 1}`,
      title: r.assessmentTitle,
      score: r.percentage,
    }));

  const handleQuickAdaptive = async () => {
    if (masteryProfile.length === 0) return;
    setLaunchingAdaptive(true);
    try {
      const latest = results[0];
      const res = await fetch("/api/adaptive/next", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previousAssessmentId: latest?.assessmentId,
          subject: latest?.subject ?? masteryProfile[0]?.subject ?? "General Studies",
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
      if (res.ok && data.assessment) {
        saveGeneratedAssessment(data.assessment);
        router.push("/assess");
      }
    } finally {
      setLaunchingAdaptive(false);
    }
  };

  return (
    <AppShell
      title="Student Dashboard"
      subtitle="Track your topic progress, spot learning gaps, and practice what matters next"
      actions={
        <Link href="/create">
          <Button variant="primary" size="sm">
            <FilePlus2 className="h-4 w-4" />
            <span>New Assessment</span>
          </Button>
        </Link>
      }
    >
      <PwaDashboardBanner />
      <StudentAssignedAssessments />
      {/* Only displayed when an uncompleted attempt genuinely exists (Issue 5 fixed) */}
      {resumableAssessment && (
        <Card className="mb-6 flex flex-wrap items-center justify-between gap-4 border-indigo-200 bg-indigo-50/50 p-4 dark:border-indigo-800/70 dark:bg-indigo-950/30">
          <div className="flex items-center gap-3">
            <PlayCircle className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                Assessment In Progress
              </p>
              <p className="text-sm font-bold text-slate-900 dark:text-white">
                {resumableAssessment.title} ({resumableAssessment.questions.length}{" "}
                Questions)
              </p>
            </div>
          </div>
          <Link href="/assess">
            <Button variant="primary" size="sm">
              <span>Continue Assessment</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        </Card>
      )}

      {/* Real Metrics Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
            <span>Completed Assessments</span>
            <BookOpen className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {completedCount}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Graded practice sessions
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
            <span>Average Score</span>
            <BarChart3 className="h-4 w-4 text-teal-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {averageScore !== null ? `${averageScore}%` : "—"}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {averageScore !== null ? "Across completed attempts" : "No submissions yet"}
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
            <span>Strong Concepts</span>
            <Award className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {strongConceptsCount}{" "}
            <span className="text-sm font-normal text-slate-400">
              / {assessedConcepts.length}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Proficient or mastered (≥65%)
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
            <span>Topics to Review</span>
            <Target className="h-4 w-4 text-rose-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {weakConcepts.length}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Recommended for focused practice
          </p>
        </Card>
      </div>

      {/* Empty State vs Data-Driven Insights */}
      {completedCount === 0 ? (
        <Card className="mt-6 p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 dark:text-indigo-400">
            <BrainCircuit className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
            Start Your First Practice Assessment
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            Enter a topic, paste class notes, or upload a textbook PDF to generate an
            interactive practice assessment and build your personal topic mastery profile.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href="/create">
              <Button variant="primary" size="lg">
                <Sparkles className="h-4 w-4" />
                <span>Create Practice Assessment</span>
              </Button>
            </Link>
            <Link href="/tutor">
              <Button variant="outline" size="lg">
                <MessageSquareText className="h-4 w-4" />
                <span>Ask AI Learning Tutor</span>
              </Button>
            </Link>
          </div>
        </Card>
      ) : (
        <div className="mt-6 grid gap-6 lg:grid-cols-12">
          {/* Performance Trajectory Chart */}
          <Card className="p-6 lg:col-span-7">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Score Progress Over Time
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Your scores across completed diagnostic and follow-up practice sets
                </p>
              </div>
              <Link
                href="/history"
                className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
              >
                Full History →
              </Link>
            </div>

            <div className="mt-5">
              <PerformanceTrendChart data={trendData} />
            </div>
          </Card>

          {/* Recommended Next Actions & Weak Concepts */}
          <Card className="flex flex-col justify-between p-6 lg:col-span-5">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Focus Areas & Next Steps
              </h2>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Updated from your recent answers
              </p>

              <div className="mt-4 space-y-2.5">
                {masteryProfile.slice(0, 5).map((m) => (
                  <div
                    key={m.concept}
                    className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/70"
                  >
                    <span className="truncate pr-2 font-medium text-slate-800 dark:text-slate-200">
                      {m.concept}
                    </span>
                    <MasteryBadge status={m.status} score={m.masteryScore} />
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-6 flex flex-wrap gap-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
              <Button
                variant="teal"
                size="sm"
                onClick={handleQuickAdaptive}
                disabled={launchingAdaptive}
              >
                {launchingAdaptive ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>Practice Weak Concepts</span>
              </Button>
              <Link href="/roadmap">
                <Button variant="outline" size="sm">
                  <Compass className="h-3.5 w-3.5" />
                  <span>Study Roadmap</span>
                </Button>
              </Link>
            </div>
          </Card>
        </div>
      )}
    </AppShell>
  );
}
