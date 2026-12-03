"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  BookOpenCheck,
  Compass,
  Loader2,
  MessageSquareText,
  Sparkles,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import {
  BloomBadge,
  Button,
  Card,
  MasteryBadge,
} from "@/components/ui/Primitives";

export default function LearningRoadmapPage() {
  const router = useRouter();
  const { results, masteryProfile, saveGeneratedAssessment } = useWorkspace();
  const [generating, setGenerating] = useState(false);

  const latestResult = results[0] ?? null;
  const revisionActivities = latestResult?.revisionPlan ?? [];

  const stage1Critical = masteryProfile.filter((m) => m.status === "critical");
  const stage2Developing = masteryProfile.filter(
    (m) => m.status === "developing" || m.status === "unassessed"
  );
  const stage3Advancing = masteryProfile.filter(
    (m) => m.status === "proficient" || m.status === "mastered"
  );

  const handleLaunchAdaptive = async () => {
    setGenerating(true);
    try {
      const res = await fetch("/api/adaptive/next", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previousAssessmentId: latestResult?.assessmentId,
          subject:
            latestResult?.subject ?? masteryProfile[0]?.subject ?? "General Studies",
          academicLevel: latestResult?.academicLevel ?? "Undergraduate",
          materialSummary: latestResult?.assessmentTitle,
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
      setGenerating(false);
    }
  };

  return (
    <AppShell
      title="Personalized Learning Roadmap"
      subtitle="Sequenced concept remediation, Socratic revision steps, and adaptive progression"
      actions={
        masteryProfile.length > 0 ? (
          <Button
            variant="teal"
            size="sm"
            onClick={handleLaunchAdaptive}
            disabled={generating}
          >
            {generating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            <span>Start Targeted Practice</span>
          </Button>
        ) : undefined
      }
    >
      {masteryProfile.length === 0 ? (
        <Card className="p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400">
            <Compass className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
            Your Adaptive Learning Roadmap Awaits Diagnostic Evidence
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600 dark:text-slate-400">
            Complete an initial diagnostic assessment so UniTest can map your concept
            gaps, misconceptions, and step-by-step study sequence.
          </p>
          <div className="mt-6">
            <Link href="/create">
              <Button variant="primary">Launch Diagnostic Assessment</Button>
            </Link>
          </div>
        </Card>
      ) : (
        <div className="space-y-6">
          {/* Active AI-Synthesized Revision Activities */}
          {revisionActivities.length > 0 && (
            <Card className="p-6">
              <div className="flex items-center gap-2">
                <BookOpenCheck className="h-5 w-5 text-teal-600 dark:text-teal-400" />
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    Immediate Recommended Study Actions
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Derived from your latest assessment ({latestResult?.assessmentTitle})
                  </p>
                </div>
              </div>

              <div className="mt-4 space-y-3">
                {revisionActivities.map((item, idx) => (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/70 md:flex-row md:items-center"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-indigo-600 dark:text-indigo-400">
                          Step 0{idx + 1}
                        </span>
                        <span className="text-sm font-bold text-slate-900 dark:text-white">
                          {item.activityTitle}
                        </span>
                        <BloomBadge level={item.targetBloomNext} />
                        <span className="font-mono text-xs text-slate-500">
                          ~{item.estimatedMinutes} min
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                        {item.studyGuidance}
                      </p>
                      <p className="text-[11px] text-indigo-700 dark:text-indigo-300">
                        <strong>Rationale:</strong> {item.whyRecommended}
                      </p>
                    </div>

                    <Link
                      href={`/tutor?concept=${encodeURIComponent(item.concept)}`}
                      className="shrink-0"
                    >
                      <Button variant="outline" size="sm">
                        <MessageSquareText className="h-3.5 w-3.5" />
                        <span>Study with Tutor</span>
                      </Button>
                    </Link>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {/* 3-Horizon Mastery Progression Lanes */}
          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="p-5">
              <div className="border-b border-slate-200 pb-3 dark:border-slate-800">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                  Phase 1 · Immediate Remediation
                </span>
                <h3 className="mt-0.5 text-sm font-bold text-slate-900 dark:text-white">
                  Foundational Concept Gaps ({stage1Critical.length})
                </h3>
              </div>

              <div className="mt-4 space-y-2.5">
                {stage1Critical.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No critical concept gaps (&lt;40%) currently active.
                  </p>
                ) : (
                  stage1Critical.map((c) => (
                    <div
                      key={c.concept}
                      className="rounded-lg border border-rose-200/70 bg-rose-50/40 p-3 dark:border-rose-900/60 dark:bg-rose-950/30"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">
                          {c.concept}
                        </span>
                        <MasteryBadge status={c.status} score={c.masteryScore} />
                      </div>
                      <Link
                        href={`/tutor?concept=${encodeURIComponent(c.concept)}`}
                        className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        <span>Review Concept</span>
                        <ArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                  ))
                )}
              </div>
            </Card>

            <Card className="p-5">
              <div className="border-b border-slate-200 pb-3 dark:border-slate-800">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                  Phase 2 · Targeted Reinforcement
                </span>
                <h3 className="mt-0.5 text-sm font-bold text-slate-900 dark:text-white">
                  Developing & Unassessed ({stage2Developing.length})
                </h3>
              </div>

              <div className="mt-4 space-y-2.5">
                {stage2Developing.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    All extracted concepts have cleared developing thresholds.
                  </p>
                ) : (
                  stage2Developing.map((c) => (
                    <div
                      key={c.concept}
                      className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">
                          {c.concept}
                        </span>
                        <MasteryBadge status={c.status} score={c.masteryScore} />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Card>

            <Card className="p-5">
              <div className="border-b border-slate-200 pb-3 dark:border-slate-800">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  Phase 3 · Cognitive Advancement
                </span>
                <h3 className="mt-0.5 text-sm font-bold text-slate-900 dark:text-white">
                  Proficient & Mastered ({stage3Advancing.length})
                </h3>
              </div>

              <div className="mt-4 space-y-2.5">
                {stage3Advancing.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Score ≥65% on concept assessments to advance concepts into higher-order
                    synthesis.
                  </p>
                ) : (
                  stage3Advancing.map((c) => (
                    <div
                      key={c.concept}
                      className="rounded-lg border border-emerald-200/70 bg-emerald-50/40 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/30"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">
                          {c.concept}
                        </span>
                        <MasteryBadge status={c.status} score={c.masteryScore} />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Card>
          </div>
        </div>
      )}
    </AppShell>
  );
}
