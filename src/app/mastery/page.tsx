"use client";

import React, { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { BarChart3, FilePlus2, Info, Layers } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import {
  Button,
  Card,
  MasteryBadge,
  Skeleton,
} from "@/components/ui/Primitives";
import type { BloomLevel, DifficultyLevel, MasteryStatus } from "@/lib/schemas";
import { cn } from "@/lib/utils";

const MetricBarChart = dynamic(
  () =>
    import("@/components/charts/AnalyticsCharts").then(
      (mod) => mod.MetricBarChart
    ),
  { ssr: false, loading: () => <Skeleton className="h-56 w-full" /> }
);

export default function MasteryAnalyticsPage() {
  const { masteryProfile, results } = useWorkspace();
  const [filterStatus, setFilterStatus] = useState<MasteryStatus | "all">("all");

  const filteredProfile = useMemo(() => {
    if (filterStatus === "all") return masteryProfile;
    return masteryProfile.filter((m) => m.status === filterStatus);
  }, [masteryProfile, filterStatus]);

  const aggregatedBloom = useMemo(() => {
    const order: BloomLevel[] = [
      "remember",
      "understand",
      "apply",
      "analyze",
      "evaluate",
      "create",
    ];
    const totals = new Map<BloomLevel, { awarded: number; max: number }>();
    for (const r of results) {
      for (const b of r.bloomBreakdown) {
        const cur = totals.get(b.bloomLevel) ?? { awarded: 0, max: 0 };
        cur.awarded += b.awarded;
        cur.max += b.max;
        totals.set(b.bloomLevel, cur);
      }
    }
    return order
      .filter((lvl) => totals.has(lvl))
      .map((lvl) => {
        const t = totals.get(lvl)!;
        return {
          bloomLevel: lvl,
          accuracy: t.max > 0 ? Math.round((t.awarded / t.max) * 100) : 0,
        };
      });
  }, [results]);

  const aggregatedDifficulty = useMemo(() => {
    const order: DifficultyLevel[] = ["easy", "medium", "hard"];
    const totals = new Map<DifficultyLevel, { awarded: number; max: number }>();
    for (const r of results) {
      for (const d of r.difficultyBreakdown) {
        const cur = totals.get(d.difficulty) ?? { awarded: 0, max: 0 };
        cur.awarded += d.awarded;
        cur.max += d.max;
        totals.set(d.difficulty, cur);
      }
    }
    return order
      .filter((lvl) => totals.has(lvl))
      .map((lvl) => {
        const t = totals.get(lvl)!;
        return {
          difficulty: lvl,
          accuracy: t.max > 0 ? Math.round((t.awarded / t.max) * 100) : 0,
        };
      });
  }, [results]);

  return (
    <AppShell
      title="Mastery & Learning Analytics"
      subtitle="Topic-by-topic progress, thinking skill accuracy, and transparent scoring"
      actions={
        <Link href="/create">
          <Button variant="primary" size="sm">
            <FilePlus2 className="h-4 w-4" />
            <span>New Assessment</span>
          </Button>
        </Link>
      }
    >
      <Card className="mb-6 border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/60">
        <div className="flex items-start gap-3">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          <div className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            <strong className="text-slate-900 dark:text-white">
              How Mastery Scores Work:
            </strong>{" "}
            Topics you haven&apos;t practiced yet stay marked{" "}
            <strong>Not Yet Practiced</strong> (never shown as 0%). Once practiced, each
            concept receives a score from <code className="font-mono">0%</code> to{" "}
            <code className="font-mono">100%</code> factoring in question difficulty and
            thinking depth, updating smoothly as you improve on follow-up sets.
          </div>
        </div>
      </Card>

      {masteryProfile.length === 0 ? (
        <Card className="p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
            <BarChart3 className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
            No Mastery Data Recorded Yet
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600 dark:text-slate-400">
            Complete your first assessment to unlock topic-wise mastery, thinking skill
            accuracy, and difficulty breakdowns.
          </p>
          <div className="mt-6">
            <Link href="/create">
              <Button variant="primary">Create First Assessment</Button>
            </Link>
          </div>
        </Card>
      ) : (
        <>
          {results.length > 0 && (
            <div className="mb-6 grid gap-6 lg:grid-cols-2">
              <Card className="p-6">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Accuracy by Thinking Skill (Bloom&apos;s Levels)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Across {results.length} completed assessment(s)
                </p>
                <div className="mt-4">
                  <MetricBarChart
                    data={aggregatedBloom}
                    xKey="bloomLevel"
                    yKey="accuracy"
                    color="#6366f1"
                  />
                </div>
              </Card>

              <Card className="p-6">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Accuracy by Question Difficulty
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Performance across Easy, Medium, and Hard questions
                </p>
                <div className="mt-4">
                  <MetricBarChart
                    data={aggregatedDifficulty}
                    xKey="difficulty"
                    yKey="accuracy"
                    color="#14b8a6"
                  />
                </div>
              </Card>
            </div>
          )}

          {/* Filter Pills */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-indigo-500" />
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Topic & Concept Mastery ({filteredProfile.length})
              </h2>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "all", label: "All Concepts" },
                  { id: "critical", label: "Needs Revision" },
                  { id: "developing", label: "Developing" },
                  { id: "proficient", label: "Proficient" },
                  { id: "mastered", label: "Mastered" },
                  { id: "unassessed", label: "Not Yet Practiced" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterStatus(tab.id)}
                  className={cn(
                    "rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                    filterStatus === tab.id
                      ? "border-indigo-600 bg-indigo-600 text-white"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Concept Mastery Cards */}
          <div className="grid gap-4 md:grid-cols-2">
            {filteredProfile.map((record) => (
              <Card key={record.concept} className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                      {record.subject} · {record.topic}
                    </span>
                    <h3 className="mt-0.5 text-base font-bold text-slate-900 dark:text-white">
                      {record.concept}
                    </h3>
                  </div>
                  <MasteryBadge status={record.status} score={record.masteryScore} />
                </div>

                {record.masteryScore !== null && (
                  <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className={cn(
                        "h-full rounded-full",
                        record.status === "mastered"
                          ? "bg-emerald-500"
                          : record.status === "proficient"
                          ? "bg-sky-500"
                          : record.status === "developing"
                          ? "bg-amber-500"
                          : "bg-rose-500"
                      )}
                      style={{ width: `${record.masteryScore}%` }}
                    />
                  </div>
                )}

                <p className="mt-3 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  {record.explanation}
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-mono">
                    Questions Practiced: {record.questionsAttempted}
                  </span>
                  {record.highestBloomDemonstrated && (
                    <span className="capitalize">
                      Highest Skill: <strong>{record.highestBloomDemonstrated}</strong>
                    </span>
                  )}
                  <span className="capitalize">
                    Next Step: <strong>{record.recommendedAction}</strong>
                  </span>
                </div>

                {record.misconceptions.length > 0 && (
                  <div className="mt-3 rounded-lg border border-rose-200/70 bg-rose-50/50 p-2.5 text-[11px] text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
                    <strong>Key Point to Clarify:</strong> {record.misconceptions[0]}
                  </div>
                )}
              </Card>
            ))}
          </div>
        </>
      )}
    </AppShell>
  );
}
