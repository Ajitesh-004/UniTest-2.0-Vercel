"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Edit3,
  Eye,
  FilePlus2,
  Loader2,
  Printer,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import { resolveMcqOptionIndex, validateEditedMcq } from "@/lib/evaluation/mcq";
import {
  BloomBadge,
  Button,
  Card,
  DifficultyBadge,
  NumericInput,
} from "@/components/ui/Primitives";
import type { Assessment, BloomLevel, DifficultyLevel, Question } from "@/lib/schemas";
import { cn } from "@/lib/utils";

export default function PaperEditorPage() {
  const router = useRouter();
  const { toast } = useToast();
  const {
    activeAssessment,
    educatorAssessments,
    updateEducatorAssessment,
    paperEditDrafts,
    savePaperEditDraft,
    startEducatorPreviewAsStudent,
  } = useWorkspace();

  const currentPaper: Assessment | null =
    activeAssessment && !("sealedGradingVault" in activeAssessment)
      ? activeAssessment
      : educatorAssessments[0] ?? null;

  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Question | null>(null);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [printMode, setPrintMode] = useState<"paper" | "answer_key">("paper");

  // Restore any unsaved question edit draft when returning to Paper Editor (Issue 4)
  useEffect(() => {
    if (!currentPaper) return;
    const saved = paperEditDrafts[currentPaper.id];
    if (saved && !editingQuestionId) {
      setEditingQuestionId(saved.editingQuestionId);
      setEditDraft(saved.editDraft);
    }
  }, [currentPaper, paperEditDrafts, editingQuestionId]);

  if (!currentPaper) {
    return (
      <AppShell
        title="Question Paper Editor & Quality Auditor"
        subtitle="Review, edit, audit, approve, and export generated question papers"
      >
        <Card className="p-10 text-center">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
            No Question Paper Selected
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Create a question paper in the Question Paper Studio first to edit items, run quality checks,
            and export Question Paper &amp; Answer Key PDFs.
          </p>
          <div className="mt-6">
            <Link href="/create?mode=educator">
              <Button variant="teal">
                <FilePlus2 className="h-4 w-4" />
                <span>Create Question Paper</span>
              </Button>
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  const updateDraftState = (nextDraft: Question | null, qId: string | null) => {
    setEditingQuestionId(qId);
    setEditDraft(nextDraft);
    if (nextDraft && qId) {
      savePaperEditDraft(currentPaper.id, {
        editingQuestionId: qId,
        editDraft: nextDraft,
        updatedAt: new Date().toISOString(),
      });
    } else {
      savePaperEditDraft(currentPaper.id, null);
    }
  };

  /**
   * Synchronizes rubric criterion points proportionally when maxMarks changes
   * so grading rubrics and maximum marks always stay consistent (Issue 6).
   */
  const handleMaxMarksChange = (nextMarks: number) => {
    if (!editDraft) return;
    const currentRubric = editDraft.rubric ?? [];
    let nextRubric = currentRubric;

    if (currentRubric.length === 1 && currentRubric[0]) {
      nextRubric = [{ ...currentRubric[0], maxPoints: nextMarks }];
    } else if (currentRubric.length > 1) {
      const oldSum = currentRubric.reduce((s, r) => s + r.maxPoints, 0);
      if (oldSum > 0) {
        const factor = nextMarks / oldSum;
        let running = 0;
        nextRubric = currentRubric.map((r, i) => {
          if (i === currentRubric.length - 1) {
            const remainder = Math.max(0.5, Number((nextMarks - running).toFixed(1)));
            return { ...r, maxPoints: remainder };
          }
          const scaled = Math.max(0.5, Number((r.maxPoints * factor).toFixed(1)));
          running += scaled;
          return { ...r, maxPoints: scaled };
        });
      }
    }

    updateDraftState(
      { ...editDraft, maxMarks: nextMarks, rubric: nextRubric },
      editDraft.id
    );
  };

  const recalculateAndSave = (questions: Question[], extra?: Partial<Assessment>) => {
    const totalMarks = questions.reduce((sum, q) => sum + q.maxMarks, 0);
    updateEducatorAssessment({
      ...currentPaper,
      ...extra,
      questions,
      totalMarks,
    });
  };

  const handleMove = (index: number, direction: -1 | 1) => {
    const nextIdx = index + direction;
    if (nextIdx < 0 || nextIdx >= currentPaper.questions.length) return;
    const copy = [...currentPaper.questions];
    const [moved] = copy.splice(index, 1);
    if (!moved) return;
    copy.splice(nextIdx, 0, moved);
    recalculateAndSave(copy);
  };

  const handleDelete = (questionId: string) => {
    if (currentPaper.questions.length <= 1) return;
    const copy = currentPaper.questions.filter((q) => q.id !== questionId);
    recalculateAndSave(copy);
    toast({
      title: "Question removed",
      description: "Total paper marks recalculated automatically.",
    });
  };

  const handleSaveEdit = () => {
    if (!editDraft) return;
    if (editDraft.maxMarks < 1 || editDraft.maxMarks > 50) {
      setError("Maximum marks must be between 1 and 50.");
      return;
    }
    let savedQuestion = editDraft;
    if (editDraft.type === "mcq") {
      const original = currentPaper.questions.find(q => q.id === editDraft.id);
      if (!original) return;
      const validated = validateEditedMcq(original, editDraft);
      if ("error" in validated) {
        setError(validated.error);
        return;
      }
      savedQuestion = validated.question;
    }
    setError(null);
    const copy = currentPaper.questions.map(q => q.id === savedQuestion.id ? savedQuestion : q);
    recalculateAndSave(copy);
    updateDraftState(null, null);
    toast({
      title: "Question updated",
      description: `Marks (${editDraft.maxMarks}) and rubric synchronized across exports.`,
      variant: "success",
    });
  };

  const handleRegenerateItem = async (question: Question) => {
    setError(null);
    setRegeneratingId(question.id);
    try {
      const res = await fetch("/api/assessments/regenerate-item", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: currentPaper.subject,
          academicLevel: currentPaper.academicLevel,
          materialSummary: currentPaper.materialSummary,
          currentQuestion: question,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to regenerate question.");
      const updatedQuestions = currentPaper.questions.map((q) =>
        q.id === question.id ? (data.question as Question) : q
      );
      recalculateAndSave(updatedQuestions);
      toast({
        title: "Question regenerated",
        description: "Replaced with a fresh item matching your blueprint.",
        variant: "success",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to regenerate item.");
    } finally {
      setRegeneratingId(null);
    }
  };

  const handleRunQualityAudit = async () => {
    setError(null);
    setAuditing(true);
    try {
      const res = await fetch("/api/assessments/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assessment: currentPaper }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Quality audit failed.");
      updateEducatorAssessment({
        ...currentPaper,
        qualityAudit: data.report,
      });
      toast({
        title: `Quality Audit Score: ${data.report.overallQualityScore}/100`,
        description: data.report.readyForApproval
          ? "Paper passed quality checks and is ready for approval."
          : "Review audit suggestions below.",
        variant: "success",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Quality audit failed.");
    } finally {
      setAuditing(false);
    }
  };

  const handlePreviewAsStudent = async () => {
    setError(null);
    setPreviewLoading(true);
    try {
      await startEducatorPreviewAsStudent(currentPaper);
      toast({
        title: "Student Preview Mode",
        description:
          "Previewing paper as a student. Your educator role and real student mastery records remain untouched.",
      });
      router.push("/assess");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not launch preview.");
      setPreviewLoading(false);
    }
  };

  const triggerExportPdf = (targetMode: "paper" | "answer_key") => {
    setPrintMode(targetMode);
    setTimeout(() => {
      window.print();
    }, 120);
  };

  return (
    <AppShell
      title="Question Paper Editor & Auditor"
      subtitle={`${currentPaper.subject} · ${currentPaper.questions.length} Questions · ${currentPaper.totalMarks} Marks`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => triggerExportPdf("paper")}
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Export Paper PDF</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => triggerExportPdf("answer_key")}
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Export Answer Key PDF</span>
          </Button>
        </div>
      }
    >
      {/* Interactive Editor Controls (Hidden when printing PDF) */}
      <div className="no-print space-y-6">
        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200">
            {error}
          </div>
        )}

        {/* Paper Header & Non-Overlapping Action Bar (Issue 7 fixed) */}
        <Card className="p-6">
          <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                  {currentPaper.subject} · {currentPaper.academicLevel}
                </span>
                <span className="rounded-md bg-slate-100 px-2.5 py-0.5 font-mono text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  {currentPaper.totalMarks} Total Marks · {currentPaper.durationMinutes} Mins
                </span>
                {currentPaper.educatorApproved && (
                  <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                    Educator Approved
                  </span>
                )}
              </div>
              <h2 className="mt-1.5 text-xl font-bold text-slate-900 dark:text-white">
                {currentPaper.title}
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                {currentPaper.materialSummary}
              </p>
            </div>

            <div className="flex shrink-0 flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
              <Button
                variant="outline"
                size="md"
                onClick={handlePreviewAsStudent}
                disabled={previewLoading}
              >
                {previewLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Eye className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                )}
                <span>Preview as Student</span>
              </Button>

              <Button
                variant="outline"
                size="md"
                onClick={handleRunQualityAudit}
                disabled={auditing}
              >
                {auditing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ShieldCheck className="h-4 w-4 text-indigo-500" />
                )}
                <span>{auditing ? "Auditing Paper..." : "Run AI Quality Auditor"}</span>
              </Button>

              <Button
                variant={currentPaper.educatorApproved ? "teal" : "primary"}
                size="md"
                onClick={() => {
                  const nextApproved = !currentPaper.educatorApproved;
                  updateEducatorAssessment({
                    ...currentPaper,
                    lifecycleStatus: nextApproved ? "ready" : "draft",
                    educatorApproved: nextApproved,
                  });
                  toast({
                    title: nextApproved
                      ? "Question paper approved"
                      : "Moved back to draft review",
                    variant: "success",
                  });
                }}
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>
                  {currentPaper.educatorApproved
                    ? "Approved for Use"
                    : "Approve Question Paper"}
                </span>
              </Button>
            </div>
          </div>

          {/* Quality Audit Results Panel */}
          {currentPaper.qualityAudit && (
            <div className="mt-5 rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-4 dark:border-indigo-800/70 dark:bg-indigo-950/30">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    AI Question Quality Audit Report
                  </h3>
                </div>
                <span className="rounded-full bg-indigo-600 px-3 py-0.5 font-mono text-xs font-semibold text-white">
                  Quality Score: {currentPaper.qualityAudit.overallQualityScore}/100
                </span>
              </div>

              <p className="mt-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                {currentPaper.qualityAudit.summary}
              </p>

              <div className="mt-3 flex flex-wrap gap-2">
                {[
                  {
                    label: "Unambiguous Wording",
                    ok: currentPaper.qualityAudit.checks.ambiguityPassed,
                  },
                  {
                    label: "Factually Accurate",
                    ok: currentPaper.qualityAudit.checks.factualAccuracyPassed,
                  },
                  {
                    label: "Zero Duplication",
                    ok: currentPaper.qualityAudit.checks.zeroDuplication,
                  },
                  {
                    label: "Difficulty Aligned",
                    ok: currentPaper.qualityAudit.checks.difficultyAligned,
                  },
                  {
                    label: "Syllabus Grounded",
                    ok: currentPaper.qualityAudit.checks.syllabusRelevant,
                  },
                ].map((chk) => (
                  <span
                    key={chk.label}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium",
                      chk.ok
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                    )}
                  >
                    {chk.ok ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : (
                      <AlertTriangle className="h-3 w-3" />
                    )}
                    <span>{chk.label}</span>
                  </span>
                ))}
              </div>

              {currentPaper.qualityAudit.issues.filter((i) => i.severity !== "pass")
                .length > 0 && (
                <div className="mt-3 space-y-2">
                  {currentPaper.qualityAudit.issues
                    .filter((i) => i.severity !== "pass")
                    .map((issue, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-slate-200 bg-white p-2.5 text-xs dark:border-slate-800 dark:bg-slate-900"
                      >
                        <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                          Q{issue.questionNumber} ({issue.category.replace("_", " ")})
                        </span>
                        : {issue.finding}
                        {issue.suggestedFix && (
                          <span className="mt-0.5 block text-teal-700 dark:text-teal-300">
                            Suggested Fix: {issue.suggestedFix}
                          </span>
                        )}
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </Card>

        {/* Editable Question List */}
        <div className="space-y-4">
          {currentPaper.questions.map((q, index) => {
            const isEditing = editingQuestionId === q.id && editDraft;
            const isRegenerating = regeneratingId === q.id;

            return (
              <Card key={q.id} className="p-5">
                {isEditing ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-bold text-indigo-600 dark:text-indigo-400">
                        Editing Question {index + 1} (Draft Auto-Preserved)
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => updateDraftState(null, null)}
                        >
                          Cancel
                        </Button>
                        <Button variant="primary" size="sm" onClick={handleSaveEdit}>
                          <Save className="h-3.5 w-3.5" />
                          <span>Save Changes</span>
                        </Button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Question Text
                      </label>
                      <textarea
                        rows={3}
                        value={editDraft.questionText}
                        onChange={(e) =>
                          updateDraftState(
                            { ...editDraft, questionText: e.target.value },
                            editDraft.id
                          )
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <label
                          htmlFor={`max-marks-${q.id}`}
                          className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                        >
                          Maximum Marks (1–50)
                        </label>
                        <NumericInput
                          id={`max-marks-${q.id}`}
                          min={1}
                          max={50}
                          value={editDraft.maxMarks}
                          onValueChange={handleMaxMarksChange}
                          className="mt-1 w-full"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Bloom&apos;s Level
                        </label>
                        <select
                          value={editDraft.bloomLevel}
                          onChange={(e) =>
                            updateDraftState(
                              {
                                ...editDraft,
                                bloomLevel: e.target.value as BloomLevel,
                              },
                              editDraft.id
                            )
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                        >
                          {[
                            "remember",
                            "understand",
                            "apply",
                            "analyze",
                            "evaluate",
                            "create",
                          ].map((lvl) => (
                            <option key={lvl} value={lvl}>
                              {lvl}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Difficulty
                        </label>
                        <select
                          value={editDraft.difficulty}
                          onChange={(e) =>
                            updateDraftState(
                              {
                                ...editDraft,
                                difficulty: e.target.value as DifficultyLevel,
                              },
                              editDraft.id
                            )
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                        >
                          <option value="easy">easy</option>
                          <option value="medium">medium</option>
                          <option value="hard">hard</option>
                        </select>
                      </div>
                    </div>

                    {editDraft.options && editDraft.options.length > 0 && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Options (One per line)
                        </label>
                        <textarea
                          rows={4}
                          value={editDraft.options.join("\n")}
                          onChange={(e) =>
                            updateDraftState(
                              {
                                ...editDraft,
                                options: e.target.value.split("\n"),
                              },
                              editDraft.id
                            )
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                        />
                      </div>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Correct Answer
                        </label>
                        <input
                          type="text"
                          value={editDraft.correctAnswer}
                          onChange={(e) =>
                            updateDraftState(
                              { ...editDraft, correctAnswer: e.target.value },
                              editDraft.id
                            )
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Concept Tag
                        </label>
                        <input
                          type="text"
                          value={editDraft.concept}
                          onChange={(e) =>
                            updateDraftState(
                              { ...editDraft, concept: e.target.value },
                              editDraft.id
                            )
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Model Answer & Explanation
                      </label>
                      <textarea
                        rows={3}
                        value={editDraft.explanation}
                        onChange={(e) =>
                          updateDraftState(
                            {
                              ...editDraft,
                              explanation: e.target.value,
                              expectedAnswer: e.target.value,
                            },
                            editDraft.id
                          )
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md bg-slate-900 px-2.5 py-0.5 font-mono text-xs font-bold text-white dark:bg-indigo-600">
                          Q{index + 1}
                        </span>
                        <span className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-600 dark:border-slate-700 dark:text-slate-300">
                          {q.type.replace("_", " ")}
                        </span>
                        <BloomBadge level={q.bloomLevel} />
                        <DifficultyBadge difficulty={q.difficulty} />
                        <span className="font-mono text-xs font-semibold text-slate-700 dark:text-slate-300">
                          [{q.maxMarks} {q.maxMarks === 1 ? "Mark" : "Marks"}]
                        </span>
                        {q.sourceReference && (
                          <span className="text-[11px] text-teal-600 dark:text-teal-400">
                            Ref: {q.sourceReference}
                          </span>
                        )}
                      </div>

                      {/* Item Action Toolbar */}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleMove(index, -1)}
                          disabled={index === 0}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800"
                          title="Move question up"
                        >
                          <ArrowUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMove(index, 1)}
                          disabled={index === currentPaper.questions.length - 1}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800"
                          title="Move question down"
                        >
                          <ArrowDown className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => updateDraftState({ ...q }, q.id)}
                          className="rounded p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                          title="Edit question, marks & rubric"
                        >
                          <Edit3 className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRegenerateItem(q)}
                          disabled={isRegenerating}
                          className="rounded p-1.5 text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/60"
                          title="Regenerate question with AI"
                        >
                          <RefreshCw
                            className={cn("h-4 w-4", isRegenerating && "animate-spin")}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(q.id)}
                          disabled={currentPaper.questions.length <= 1}
                          className="rounded p-1.5 text-rose-500 hover:bg-rose-50 disabled:opacity-30 dark:hover:bg-rose-950/60"
                          title="Delete question"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <p className="mt-3 text-sm font-medium leading-relaxed text-slate-900 dark:text-white">
                      {q.questionText}
                    </p>

                    {q.options && q.options.length > 0 && (
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        {q.options.map((opt, oIdx) => {
                          const isCorrect = q.type === "mcq"
                            ? oIdx === resolveMcqOptionIndex(q.options, q.correctAnswer)
                            : opt.trim().toLowerCase() === q.correctAnswer.trim().toLowerCase();
                          return (
                            <div
                              key={oIdx}
                              className={cn(
                                "rounded-lg border px-3 py-2 text-xs leading-relaxed",
                                isCorrect
                                  ? "border-emerald-300 bg-emerald-50/70 font-semibold text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                                  : "border-slate-200 bg-slate-50/60 text-slate-700 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300"
                              )}
                            >
                              <span className="mr-1.5 font-mono font-bold">
                                {String.fromCharCode(65 + oIdx)}.
                              </span>
                              {opt}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Answer Key & Rubric Preview */}
                    <div className="mt-4 rounded-lg border border-slate-200/80 bg-slate-50/80 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950/60">
                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                        Concept:{" "}
                        <span className="text-indigo-600 dark:text-indigo-400">
                          {q.concept}
                        </span>{" "}
                        · Expected Key:{" "}
                        <span className="text-emerald-700 dark:text-emerald-400">
                          {q.correctAnswer}
                        </span>
                      </div>
                      <p className="mt-1.5 leading-relaxed text-slate-600 dark:text-slate-400">
                        <strong>Explanation:</strong> {q.explanation}
                      </p>
                      {q.rubric && q.rubric.length > 0 && (
                        <div className="mt-2 border-t border-slate-200 pt-2 dark:border-slate-800">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            Marking Rubric ({q.maxMarks}m total):
                          </span>
                          <ul className="mt-1 space-y-1 text-slate-600 dark:text-slate-400">
                            {q.rubric.map((r, rIdx) => (
                              <li key={rIdx}>
                                • <strong className="font-mono">[{r.maxPoints}m]</strong>{" "}
                                {r.criterion}: {r.description}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      </div>

      {/* Dedicated Print / PDF Export Layout */}
      <div className="hidden print-only">
        <div className="mb-6 border-b-2 border-slate-900 pb-4">
          <div className="flex items-start justify-between">
            <div>
              <h1 className="text-xl font-bold uppercase">{currentPaper.title}</h1>
              <p className="mt-1 text-sm">
                Subject: <strong>{currentPaper.subject}</strong> | Level:{" "}
                <strong>{currentPaper.academicLevel}</strong>
              </p>
            </div>
            <div className="text-right font-mono text-sm">
              <div>Maximum Marks: {currentPaper.totalMarks}</div>
              <div>Duration: {currentPaper.durationMinutes} Minutes</div>
              <div className="mt-1 font-bold uppercase">
                {printMode === "paper"
                  ? "QUESTION PAPER"
                  : "OFFICIAL ANSWER KEY & MARKING RUBRIC"}
              </div>
            </div>
          </div>
          {printMode === "paper" && (
            <p className="mt-3 text-xs italic">
              Instructions: Attempt all questions. Marks are indicated against each question. Write
              legible, structured responses for subjective items.
            </p>
          )}
        </div>

        <div className="space-y-5">
          {currentPaper.questions.map((q, idx) => (
            <div key={q.id} className="print-break-inside-avoid border-b border-slate-200 pb-4">
              <div className="flex items-baseline justify-between">
                <p className="text-sm font-semibold">
                  Q{idx + 1}. {q.questionText}
                </p>
                <span className="ml-4 shrink-0 font-mono text-xs font-bold">
                  [{q.maxMarks} {q.maxMarks === 1 ? "Mark" : "Marks"}]
                </span>
              </div>

              {q.options && q.options.length > 0 && (
                <div className="mt-2 grid grid-cols-2 gap-1.5 pl-4 text-xs">
                  {q.options.map((opt, oIdx) => (
                    <div key={oIdx}>
                      ({String.fromCharCode(65 + oIdx)}) {opt}
                    </div>
                  ))}
                </div>
              )}

              {printMode === "answer_key" && (
                <div className="mt-2 space-y-1 rounded border border-slate-300 bg-slate-50 p-2 pl-4 text-xs">
                  {q.type === "mcq" && (
                    <div>
                      <strong>Correct Choice:</strong>{" "}
                      {q.options[resolveMcqOptionIndex(q.options, q.correctAnswer)] ?? q.correctAnswer}
                    </div>
                  )}
                  <div>
                    <strong>{q.type === "mcq" ? "Expected Answer:" : "Correct / Expected Answer:"}</strong>{" "}
                    {q.expectedAnswer}
                  </div>
                  <div>
                    <strong>Explanation:</strong> {q.explanation}
                  </div>
                  <div>
                    <strong>Bloom&apos;s Level:</strong> {q.bloomLevel} |{" "}
                    <strong>Concept:</strong> {q.concept}
                  </div>
                  {q.rubric.length > 0 && (
                    <div>
                      <strong>Rubric ({q.maxMarks}m):</strong>{" "}
                      {q.rubric
                        .map((r) => `[${r.maxPoints}m] ${r.criterion} (${r.description})`)
                        .join("; ")}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
