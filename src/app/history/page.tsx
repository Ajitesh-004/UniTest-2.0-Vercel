"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Clock,
  FileEdit,
  FilePlus2,
  History,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import { ActionDecisionBadge, Button, Card } from "@/components/ui/Primitives";
import { formatDuration } from "@/lib/utils";

export default function AssessmentHistoryPage() {
  const router = useRouter();
  const { toast } = useToast();
  const {
    results,
    educatorAssessments,
    setActiveAssessment,
    startRetakeAssessment,
  } = useWorkspace();
  const [retakingId, setRetakingId] = useState<string | null>(null);

  const handleRetake = async (assessmentId: string) => {
    setRetakingId(assessmentId);
    try {
      const next = await startRetakeAssessment(assessmentId);
      toast({
        title: `Retake Attempt #${next.attemptNumber ?? 2} Ready`,
        description: "Previous results remain saved in your history.",
        variant: "success",
      });
      router.push("/assess");
    } catch (err) {
      toast({
        title: "Unable to start retake",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "error",
      });
      setRetakingId(null);
    }
  };

  return (
    <AppShell
      title="Assessment & Question Paper History"
      subtitle="Review completed assessment reports, start fresh retakes, or open saved educator papers"
      actions={
        <Link href="/create">
          <Button variant="primary" size="sm">
            <FilePlus2 className="h-4 w-4" />
            <span>New Assessment</span>
          </Button>
        </Link>
      }
    >
      <div className="space-y-8">
        {/* Completed Student & Adaptive Evaluations */}
        <section>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Completed Assessments ({results.length})
          </h2>

          {results.length === 0 ? (
            <Card className="mt-3 p-8 text-center">
              <History className="mx-auto h-7 w-7 text-slate-400" />
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                No completed assessments yet. Completed practice tests move here automatically.
              </p>
            </Card>
          ) : (
            <div className="mt-3 space-y-3">
              {results.map((r) => (
                <Card
                  key={r.id}
                  className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                        {r.subject}
                      </span>
                      {r.attemptNumber && r.attemptNumber > 1 && (
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          Attempt #{r.attemptNumber}
                        </span>
                      )}
                      {r.mode === "adaptive" && (
                        <span className="rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                          Adaptive Follow-Up
                        </span>
                      )}
                      <span className="text-xs text-slate-400">
                        {new Date(r.submittedAt).toLocaleString()}
                      </span>
                    </div>

                    <h3 className="mt-1 truncate text-base font-bold text-slate-900 dark:text-white">
                      {r.assessmentTitle}
                    </h3>

                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono font-bold text-slate-900 dark:text-white">
                        Score: {r.percentage}% ({r.totalMarksAwarded}/{r.totalMaxMarks})
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" />
                        {formatDuration(r.durationTakenSeconds)}
                      </span>
                      <ActionDecisionBadge action={r.overallDecision} />
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleRetake(r.assessmentId)}
                      disabled={retakingId === r.assessmentId}
                    >
                      {retakingId === r.assessmentId ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" />
                      )}
                      <span>Retake</span>
                    </Button>

                    <Link href={`/results?id=${encodeURIComponent(r.id)}`}>
                      <Button variant="primary" size="sm">
                        <span>View Report</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Button>
                    </Link>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </section>

        {/* Saved Educator Question Papers */}
        <section>
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Saved Educator Question Papers ({educatorAssessments.length})
          </h2>

          {educatorAssessments.length === 0 ? (
            <Card className="mt-3 p-8 text-center">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                No educator question papers saved yet.
              </p>
            </Card>
          ) : (
            <div className="mt-3 space-y-3">
              {educatorAssessments.map((paper) => (
                <Card
                  key={paper.id}
                  className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-teal-600 dark:text-teal-400">
                      {paper.subject} · {paper.academicLevel}
                    </span>
                    <h3 className="mt-0.5 truncate text-base font-bold text-slate-900 dark:text-white">
                      {paper.title}
                    </h3>
                    <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {paper.questions.length} Questions · {paper.totalMarks} Marks ·{" "}
                      {paper.durationMinutes} Mins
                    </p>
                  </div>

                  <Button
                    variant="teal"
                    size="sm"
                    onClick={() => {
                      setActiveAssessment(paper);
                      router.push("/paper-editor");
                    }}
                  >
                    <FileEdit className="h-3.5 w-3.5" />
                    <span>Open in Editor</span>
                  </Button>
                </Card>
              ))}
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}
