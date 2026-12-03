"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BookOpen,
  CheckCircle2,
  Eye,
  FileEdit,
  FilePlus2,
  FileText,
  Layers,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import { PwaDashboardBanner } from "@/components/pwa/PwaProvider";
import { BloomBadge, Button, Card } from "@/components/ui/Primitives";
import type { Assessment } from "@/lib/schemas";

export default function EducatorDashboardPage() {
  const router = useRouter();
  const { toast } = useToast();
  const {
    educatorAssessments,
    setActiveAssessment,
    startEducatorPreviewAsStudent,
  } = useWorkspace();
  const [previewingId, setPreviewingId] = useState<string | null>(null);

  const approvedCount = educatorAssessments.filter((p) => p.educatorApproved).length;
  const auditedCount = educatorAssessments.filter((p) => Boolean(p.qualityAudit)).length;
  const totalQuestions = educatorAssessments.reduce(
    (s, p) => s + p.questions.length,
    0
  );

  const handlePreview = async (paper: Assessment) => {
    setPreviewingId(paper.id);
    try {
      await startEducatorPreviewAsStudent(paper);
      toast({
        title: "Student Preview Started",
        description:
          "Testing question paper as a student without changing your educator role.",
      });
      router.push("/assess");
    } finally {
      setPreviewingId(null);
    }
  };

  return (
    <AppShell
      title="Teacher Dashboard"
      subtitle="Create customizable question papers, review question quality, and export print-ready PDFs"
      actions={
        <Link href="/create?mode=educator">
          <Button variant="teal" size="sm">
            <FilePlus2 className="h-4 w-4" />
            <span>New Question Paper</span>
          </Button>
        </Link>
      }
    >
      <PwaDashboardBanner />

      {/* Top KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
            <span>Generated Papers</span>
            <BookOpen className="h-4 w-4 text-teal-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {educatorAssessments.length}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Saved in workspace
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
            <span>Total Curated Items</span>
            <Layers className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {totalQuestions}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            With rubrics & answer keys
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
            <span>Quality Audited</span>
            <ShieldCheck className="h-4 w-4 text-sky-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {auditedCount}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Checked for ambiguity & alignment
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
            <span>Educator Approved</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-slate-900 dark:text-white">
            {approvedCount}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Verified ready for export
          </p>
        </Card>
      </div>

      {educatorAssessments.length === 0 ? (
        <Card className="mt-6 p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400">
            <FileText className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
            No Question Papers Created Yet
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            Use the Educator Question Paper Studio to generate structured papers from topics,
            textbooks, or PDFs with customizable Bloom&apos;s Taxonomy blueprints, marking rubrics,
            AI quality auditing, and separate Question Paper & Answer Key PDF exports.
          </p>
          <div className="mt-6">
            <Link href="/create?mode=educator">
              <Button variant="teal" size="lg">
                <FilePlus2 className="h-4 w-4" />
                <span>Create Your First Question Paper</span>
              </Button>
            </Link>
          </div>
        </Card>
      ) : (
        <div className="mt-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Saved Examination Papers
          </h2>

          <div className="grid gap-4 md:grid-cols-2">
            {educatorAssessments.map((paper) => (
              <Card key={paper.id} className="flex flex-col justify-between p-5">
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-xs font-semibold text-teal-600 dark:text-teal-400">
                        {paper.subject} · {paper.academicLevel}
                      </span>
                      <h3 className="mt-0.5 truncate text-base font-bold text-slate-900 dark:text-white">
                        {paper.title}
                      </h3>
                    </div>
                    {paper.educatorApproved ? (
                      <span className="shrink-0 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                        Approved
                      </span>
                    ) : (
                      <span className="shrink-0 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        Draft Review
                      </span>
                    )}
                  </div>

                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    {paper.materialSummary}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono">{paper.questions.length} Questions</span>
                    <span>·</span>
                    <span className="font-mono">{paper.totalMarks} Marks</span>
                    <span>·</span>
                    <span className="font-mono">{paper.durationMinutes} Mins</span>
                    {paper.qualityAudit && (
                      <>
                        <span>·</span>
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          Audit Score: {paper.qualityAudit.overallQualityScore}/100
                        </span>
                      </>
                    )}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {Array.from(new Set(paper.questions.map((q) => q.bloomLevel))).map(
                      (lvl) => (
                        <BloomBadge key={lvl} level={lvl} />
                      )
                    )}
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <Button
                    variant="teal"
                    size="sm"
                    onClick={() => {
                      setActiveAssessment(paper);
                      router.push("/paper-editor");
                    }}
                  >
                    <FileEdit className="h-3.5 w-3.5" />
                    <span>Edit & Export PDF</span>
                  </Button>

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handlePreview(paper)}
                    disabled={previewingId === paper.id}
                  >
                    {previewingId === paper.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                    <span>Preview as Student</span>
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}
    </AppShell>
  );
}
