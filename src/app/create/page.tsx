"use client";

import React, { Suspense, useEffect, useState } from "react";
import { CLASSROOM_CONSENT_POLICY_VERSION } from "@/lib/classrooms/consent";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  BookOpen,
  FileText,
  FileUp,
  GraduationCap,
  Loader2,
  School,
  Sliders,
  Sparkles,
  Trash2,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/components/providers/AuthProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import Link from "next/link";
import {
  Button,
  Card,
  NumericInput,
  Skeleton,
} from "@/components/ui/Primitives";
import { prepareAttachment, validateTotalSubmissionPayloadBytes } from "@/lib/assessments/attachment-validation";
import {
  DOCUMENT_MIME_TYPES,
  formatUploadBytes,
  OVERSIZED_REQUEST_MESSAGE,
  VERCEL_UPLOAD_LIMITS,
} from "@/lib/assessments/upload-policy";
import {
  AssessmentGenerationMetadataSchema,
  QUESTION_COUNT_FOR_TYPES,
  QUESTION_TYPES_REQUIRED,
  type BloomDistribution,
  type BloomLevel,
  type DifficultyDistribution,
  type QuestionType,
  type UploadedMedia,
} from "@/lib/schemas";
import { cn } from "@/lib/utils";

const STARTER_TOPICS = [
  {
    subject: "Computer Science",
    level: "Undergraduate",
    topic:
      "Graph Traversal Algorithms (BFS, DFS), Shortest Paths (Dijkstra), and Cycle Detection",
  },
  {
    subject: "Biology",
    level: "High School",
    topic:
      "Cellular Respiration: Glycolysis, Krebs Cycle, and Oxidative Phosphorylation",
  },
  {
    subject: "Physics",
    level: "Undergraduate",
    topic:
      "Laws of Thermodynamics, Entropy, Carnot Engines, and Heat Transfer",
  },
  {
    subject: "Economics",
    level: "Undergraduate",
    topic:
      "Monetary & Fiscal Policy, Inflation Dynamics, and Central Bank Interest Rate Transmission",
  },
];

const QUESTION_TYPE_OPTIONS: { value: QuestionType; label: string }[] = [
  { value: "mcq", label: "Multiple Choice (MCQ)" },
  { value: "true_false", label: "True / False" },
  { value: "short_answer", label: "Short Answer" },
  { value: "long_answer", label: "Long Answer" },
  { value: "application", label: "Application / Case" },
];

const BLOOM_OPTIONS: { value: BloomLevel; label: string }[] = [
  { value: "remember", label: "Remember" },
  { value: "understand", label: "Understand" },
  { value: "apply", label: "Apply" },
  { value: "analyze", label: "Analyze" },
  { value: "evaluate", label: "Evaluate" },
  { value: "create", label: "Create" },
];

function CreateStudioContent({ onReset }: { onReset: () => void }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const { user, authLoading } = useAuth();
  const { health, saveGeneratedAssessment, studentEnrollments } = useWorkspace();
  const shareableClassrooms = studentEnrollments.filter(({ consent }) =>
    consent?.granted === true && consent.policyVersion === CLASSROOM_CONSENT_POLICY_VERSION
  );
  const [classroomId, setClassroomId] = useState("");
  const uploadLimits = health?.uploadLimits ?? VERCEL_UPLOAD_LIMITS;

  const mode: "student" | "educator" =
    user?.role === "teacher" ? "educator" : "student";
  const [inputTab, setInputTab] = useState<"topic" | "text" | "file">("topic");

  const [examTitle, setExamTitle] = useState("");
  const [subject, setSubject] = useState("");
  const [academicLevel, setAcademicLevel] = useState("");
  const [topic, setTopic] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [uploadedFile, setUploadedFile] = useState<UploadedMedia | null>(null);
  const [processingFile, setProcessingFile] = useState(false);

  const [questionCount, setQuestionCount] = useState(6);
  const [durationMinutes, setDurationMinutes] = useState(20);
  const [questionTypes, setQuestionTypes] = useState<QuestionType[]>([]);
  const [bloomLevels, setBloomLevels] = useState<BloomLevel[]>([
    "understand",
    "apply",
    "analyze",
  ]);
  const [difficultyFocus, setDifficultyFocus] = useState<
    "balanced" | "easy" | "medium" | "hard" | "custom"
  >("balanced");

  const [difficultyDist, setDifficultyDist] = useState<DifficultyDistribution>({
    easy: 30,
    medium: 50,
    hard: 20,
  });

  const [bloomDist, setBloomDist] = useState<BloomDistribution>({
    remember: 15,
    understand: 25,
    apply: 25,
    analyze: 20,
    evaluate: 10,
    create: 5,
  });

  const [loading, setLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Redirect unauthenticated users requesting ?mode=educator to sign in as a Teacher
  useEffect(() => {
    const qMode = searchParams.get("mode");
    const qTopic = searchParams.get("topic");

    if (qTopic) setTopic(qTopic);

    if (!authLoading && qMode === "educator") {
      if (!user) {
        router.replace("/login?next=%2Fcreate%3Fmode%3Deducator");
      } else if (user.role !== "teacher") {
        toast({
          title: "Teacher account required for Blueprint Studio",
          description: "Opened Student Diagnostic Mode for your student account.",
          variant: "info",
        });
        router.replace("/create");
      }
    }
  }, [authLoading, user, searchParams, router, toast]);

  const toggleQuestionType = (qt: QuestionType) => {
    setQuestionTypes((prev) =>
      prev.includes(qt) ? prev.filter((x) => x !== qt) : [...prev, qt]
    );
  };

  const toggleBloom = (bl: BloomLevel) => {
    setBloomLevels((prev) =>
      prev.includes(bl)
        ? prev.length > 1
          ? prev.filter((x) => x !== bl)
          : prev
        : [...prev, bl]
    );
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || processingFile || loading) return;
    setError(null);
    setProcessingFile(true);
    try {
      const prepared = await prepareAttachment(file, "document", uploadLimits);
      setUploadedFile(prepared);
      toast({
        title: "Study material attached",
        description: `${prepared.fileName} is ready for analysis.`,
        variant: "success",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the selected file. Choose the file again.");
    } finally {
      setProcessingFile(false);
    }
  };

  const metadata = AssessmentGenerationMetadataSchema.safeParse({ subject, academicLevel });
  const sourceError =
    inputTab === "topic" && !topic.trim()
      ? "Please enter a learning topic or select one of the topic starters below."
      : inputTab === "text" && !sourceText.trim()
        ? "Please paste textbook notes or syllabus content to analyze."
        : inputTab === "file" && !uploadedFile
          ? "Please upload a PDF, textbook image, or text document."
          : null;
  const questionTypesError = questionTypes.length === 0
    ? QUESTION_TYPES_REQUIRED
    : questionTypes.length > questionCount ? QUESTION_COUNT_FOR_TYPES : null;
  const canGenerate = !loading && !processingFile && !authLoading && Boolean(user?.emailVerified) &&
    metadata.success && !sourceError && !questionTypesError;

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || processingFile || authLoading) return;
    setError(null);

    if (!user?.emailVerified) {
      setError("Sign in with a verified account to generate an assessment.");
      return;
    }
    if (!metadata.success) {
      setError(metadata.error.issues[0]?.message ?? "Enter a subject and select an education level.");
      return;
    }
    if (sourceError) {
      setError(sourceError);
      return;
    }
    if (questionTypesError) {
      setError(questionTypesError);
      return;
    }

    setLoading(true);
    setLoadingStage("Reading your material & identifying key concepts...");

    const stageTimer1 = setTimeout(() => {
      setLoadingStage("Crafting questions, answer options & marking criteria...");
    }, 3200);
    const stageTimer2 = setTimeout(() => {
      setLoadingStage(
        mode === "educator"
          ? "Structuring educator answer key & marking scheme..."
          : "Preparing your interactive practice session..."
      );
    }, 6800);

    try {
      const payload = {
        mode,
        classroomId: mode === "student" && classroomId ? classroomId : undefined,
        examTitle: examTitle.trim() || undefined,
        ...metadata.data,
        topic: inputTab === "topic" || topic.trim() ? topic.trim() : undefined,
        sourceText: inputTab === "text" ? sourceText.trim() : undefined,
        uploadedFile: inputTab === "file" && uploadedFile ? uploadedFile : undefined,
        questionCount,
        durationMinutes,
        questionTypes,
        difficultyFocus:
          mode === "educator"
            ? difficultyFocus
            : difficultyFocus === "custom"
            ? "balanced"
            : difficultyFocus,
        difficultyDistribution:
          difficultyFocus === "custom" ? difficultyDist : undefined,
        bloomLevels,
        bloomDistribution: mode === "educator" ? bloomDist : undefined,
      };

      const serializedBody = JSON.stringify(payload);
      const sizeCheck = validateTotalSubmissionPayloadBytes(serializedBody, uploadLimits.requestBytes);
      if (!sizeCheck.valid) throw new Error(sizeCheck.error);

      const res = await fetch("/api/assessments/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serializedBody,
      });

      if (res.status === 413) throw new Error(OVERSIZED_REQUEST_MESSAGE);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Assessment generation failed.");
      }

      saveGeneratedAssessment(data.assessment);
      toast({
        title:
          mode === "educator"
            ? "Question paper generated"
            : "Diagnostic assessment ready",
        description: `${data.assessment.questions.length} questions created for ${data.assessment.subject}.`,
        variant: "success",
      });

      if (mode === "educator") {
        router.push("/paper-editor");
      } else {
        router.push("/assess");
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "An unexpected error occurred during generation."
      );
    } finally {
      clearTimeout(stageTimer1);
      clearTimeout(stageTimer2);
      setLoading(false);
    }
  };

  return (
    <AppShell
      title={
        mode === "educator"
          ? "Educator Question Paper Studio"
          : "Create Practice Assessment"
      }
      subtitle={
        mode === "educator"
          ? "Configure examination blueprints, Bloom's Taxonomy weights, and generate auditable papers"
          : "Turn any topic, notes, or PDF into a personalized diagnostic practice session"
      }
    >
      {/* Role-Specific Studio Header (Issue 9: No confusing role-switching toggle) */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
          {mode === "educator" ? (
            <>
              <School className="h-4 w-4 text-teal-600 dark:text-teal-400" />
              <span>Educator Blueprint Studio (Teacher Account)</span>
            </>
          ) : (
            <>
              <GraduationCap className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <span>Student Diagnostic Mode</span>
            </>
          )}
        </div>

        {!user && (
          <Link
            href="/login?next=%2Fcreate%3Fmode%3Deducator"
            className="text-xs font-semibold text-teal-600 hover:underline dark:text-teal-400"
          >
            Are you a teacher? Sign in to create question papers →
          </Link>
        )}
      </div>

      {!authLoading && !user && (
        <div className="mb-6 flex flex-col justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 text-xs text-slate-800 dark:border-indigo-900/70 dark:bg-indigo-950/40 dark:text-slate-200 sm:flex-row sm:items-center">
          <div>
            <p className="font-semibold text-indigo-950 dark:text-indigo-200">
              Sign in with a verified account to generate assessments
            </p>
            <p className="mt-0.5 text-slate-600 dark:text-slate-400">
              Generating personalized practice tests, AI grading, and tutoring require a signed-in, email-verified UniTest account.
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Link href="/login?next=%2Fcreate">
              <Button variant="primary" size="sm">
                Sign In
              </Button>
            </Link>
            <Link href="/signup">
              <Button variant="outline" size="sm">
                Create Account
              </Button>
            </Link>
          </div>
        </div>
      )}

      {!authLoading && user && !user.emailVerified && (
        <div className="mb-6 flex flex-col justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-xs text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200 sm:flex-row sm:items-center">
          <div>
            <p className="font-semibold">Email verification required before generating</p>
            <p className="mt-0.5 text-amber-800 dark:text-amber-300/90">
              Confirm your email address in Account Profile to unlock assessment generation, grading, and tutoring.
            </p>
          </div>
          <Link href="/profile" className="shrink-0">
            <Button variant="outline" size="sm">
              Verify Email in Profile
            </Button>
          </Link>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-6 flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
          <div>
            <p className="font-semibold">Unable to Generate</p>
            <p className="mt-0.5 text-xs leading-relaxed">{error}</p>
          </div>
        </div>
      )}

      {loading ? (
        <Card className="p-8">
          <div className="flex flex-col items-center text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-indigo-600/10 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
              Building Your {mode === "educator" ? "Question Paper" : "Assessment"}
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {loadingStage}
            </p>
          </div>

          <div className="mt-8 space-y-4">
            <Skeleton className="h-16 w-full" />
            <div className="grid gap-4 sm:grid-cols-2">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
            <Skeleton className="h-24 w-full" />
          </div>
        </Card>
      ) : (
        <form
          onSubmit={handleGenerate}
          onReset={(event) => {
            event.preventDefault();
            onReset();
          }}
          className="grid grid-cols-1 gap-6 lg:grid-cols-12"
        >
          {/* Left Column: Learning Material Input */}
          <div className="space-y-6 lg:col-span-7">
            {mode === "student" && (shareableClassrooms.length > 0 || classroomId) && (
              <Card className="p-6">
                <label htmlFor="assessment-classroom" className="block text-sm font-semibold">Who can see your results?</label>
                <select
                  id="assessment-classroom"
                  value={classroomId}
                  onChange={(event) => setClassroomId(event.target.value)}
                  className="mt-2 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">Only me · Private practice</option>
                  {classroomId && !shareableClassrooms.some(room => room.classroomId === classroomId) && (
                    <option value={classroomId}>Classroom sharing unavailable</option>
                  )}
                  {shareableClassrooms.map(room => (
                    <option key={room.id} value={room.classroomId}>{room.classroomName} · {room.teacherName}</option>
                  ))}
                </select>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
                  Choosing a classroom shares the assessment title, completion date and score with its teacher under your current consent.
                </p>
              </Card>
            )}
            <Card className="p-6">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                1. Study Material Source
              </h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                Enter a topic, paste notes, or upload a textbook PDF or diagram image.
              </p>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                Gemini processes the material you submit for AI generation. Use material you have permission to share. Leave out personal, confidential, or sensitive information.
              </p>

              {/* Source Type Tabs */}
              <div className="mt-4 grid grid-cols-3 gap-2 rounded-lg bg-slate-100 p-1 dark:bg-slate-800/80">
                {[
                  { id: "topic" as const, label: "Topic / Syllabus", icon: BookOpen },
                  { id: "text" as const, label: "Paste Text / Notes", icon: FileText },
                  { id: "file" as const, label: "PDF or Image", icon: FileUp },
                ].map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setInputTab(tab.id)}
                      className={cn(
                        "flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-md px-1 py-1.5 text-center text-xs font-semibold transition-all sm:flex-row sm:gap-1.5",
                        inputTab === tab.id
                          ? "bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white"
                          : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Tab Content */}
              <div className="mt-5">
                {inputTab === "topic" && (
                  <div className="space-y-4">
                    <div>
                      <label
                        htmlFor="topic-input"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        Topic, Chapter, or Learning Goal
                      </label>
                      <textarea
                        id="topic-input"
                        rows={3}
                        value={topic}
                        onChange={(e) => setTopic(e.target.value)}
                        placeholder="e.g., Electromagnetic Induction: Faraday's Law, Lenz's Law, and Eddy Currents..."
                        className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>

                    <div>
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Sample Topics (Click to Pre-Fill)
                      </span>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        {STARTER_TOPICS.map((preset) => (
                          <button
                            key={preset.topic}
                            type="button"
                            onClick={() => {
                              setSubject(preset.subject);
                              setAcademicLevel(preset.level);
                              setTopic(preset.topic);
                            }}
                            className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 text-left transition-colors hover:border-indigo-400 hover:bg-indigo-50/40 dark:border-slate-800 dark:bg-slate-900/60 dark:hover:border-indigo-500/60"
                          >
                            <div className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                              {preset.subject} · {preset.level}
                            </div>
                            <div className="mt-0.5 line-clamp-2 text-xs text-slate-700 dark:text-slate-300">
                              {preset.topic}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {inputTab === "text" && (
                  <div className="space-y-3">
                    <label
                      htmlFor="source-text"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Paste Textbook Passage, Lecture Notes, or Syllabus
                    </label>
                    <textarea
                      id="source-text"
                      rows={8}
                      value={sourceText}
                      onChange={(e) => setSourceText(e.target.value)}
                      placeholder="Paste your study notes or chapter text here. Questions and explanations will be grounded directly in this material..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {sourceText.length.toLocaleString()} / 40,000 characters
                    </p>
                  </div>
                )}

                {inputTab === "file" && (
                  <div className="space-y-4">
                    {!uploadedFile ? (
                      <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-6 py-10 text-center transition-colors hover:border-indigo-500 hover:bg-indigo-50/30 focus-within:ring-2 focus-within:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950/50 dark:hover:border-indigo-400">
                        <FileUp className="h-8 w-8 text-indigo-500" />
                        <span className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">
                          Select a PDF, Textbook Page, or Diagram Image
                        </span>
                        <span className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                          PDF, PNG, JPEG, WebP, or TXT. Attached file limit: {formatUploadBytes(uploadLimits.documentBytes)}.
                        </span>
                        <input
                          type="file"
                          accept={DOCUMENT_MIME_TYPES.join(",")}
                          disabled={processingFile || loading}
                          onChange={handleFileUpload}
                          className="sr-only"
                        />
                      </label>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/60 p-4 dark:border-teal-800/70 dark:bg-teal-950/40">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                            {uploadedFile.fileName}
                          </p>
                          <p className="text-xs text-teal-700 dark:text-teal-300">
                            {uploadedFile.mimeType} · Ready for Document Analysis
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex min-h-11 cursor-pointer items-center rounded-md px-2 text-xs font-medium text-indigo-600 focus-within:ring-2 focus-within:ring-indigo-500 dark:text-indigo-400">
                            Replace File
                            <input
                              className="sr-only"
                              type="file"
                              accept={DOCUMENT_MIME_TYPES.join(",")}
                              onChange={handleFileUpload}
                              disabled={processingFile || loading}
                            />
                          </label>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="min-h-11 min-w-11"
                            disabled={processingFile || loading}
                            onClick={() => {
                              setUploadedFile(null);
                              setError(null);
                            }}
                            aria-label="Remove uploaded file"
                          >
                            <Trash2 className="h-4 w-4 text-rose-500" />
                          </Button>
                        </div>
                      </div>
                    )}
                    {processingFile && <p role="status" className="text-xs">Preparing attachment…</p>}

                    <div>
                      <label
                        htmlFor="file-focus"
                        className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        Optional Chapter / Focus Note
                      </label>
                      <input
                        id="file-focus"
                        type="text"
                        value={topic}
                        onChange={(e) => setTopic(e.target.value)}
                        placeholder="e.g., Focus on Section 2 diagrams and worked derivations"
                        className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  </div>
                )}
              </div>
            </Card>

            {/* Subject & Metadata Card */}
            <Card className="p-6">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                2. Subject & Education Level
              </h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="exam-title"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Custom Title (Optional — Auto-generated if left blank)
                  </label>
                  <input
                    id="exam-title"
                    type="text"
                    value={examTitle}
                    onChange={(e) => setExamTitle(e.target.value)}
                    placeholder="e.g., Mid-Semester Examination: Data Structures & Graph Theory"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <div>
                  <label
                    htmlFor="subject-field"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Subject (required)
                  </label>
                  <input
                    id="subject-field"
                    type="text"
                    required
                    maxLength={120}
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="Enter a subject"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <div>
                  <label
                    htmlFor="level-field"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Education level (required)
                  </label>
                  <select
                    id="level-field"
                    required
                    value={academicLevel}
                    onChange={(e) => setAcademicLevel(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  >
                    <option value="" disabled>Select education level</option>
                    <option value="Middle School">Middle School</option>
                    <option value="High School">High School / AP / IB</option>
                    <option value="Undergraduate">Undergraduate University</option>
                    <option value="Graduate">Graduate / Postgraduate</option>
                    <option value="Professional Certification">
                      Professional / Competitive Exam
                    </option>
                  </select>
                </div>
              </div>
            </Card>
          </div>

          {/* Right Column: Blueprint, Question Types & Bloom's Taxonomy */}
          <div className="space-y-6 lg:col-span-5">
            <Card className="p-6">
              <div className="flex items-center gap-2">
                <Sliders className="h-4 w-4 text-indigo-500" />
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  3. {mode === "educator" ? "Examination Blueprint" : "Practice Settings"}
                </h2>
              </div>

              {/* Count & Duration */}
              <div className="mt-4 grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="q-count"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Questions:{" "}
                    <span className="font-mono text-indigo-600 dark:text-indigo-400">
                      {questionCount}
                    </span>
                  </label>
                  <input
                    id="q-count"
                    type="range"
                    min={3}
                    max={15}
                    value={questionCount}
                    onChange={(e) => setQuestionCount(Number(e.target.value))}
                    className="mt-2 w-full accent-indigo-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="duration-min"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Duration (Minutes)
                  </label>
                  <NumericInput
                    id="duration-min"
                    min={3}
                    max={180}
                    value={durationMinutes}
                    onValueChange={setDurationMinutes}
                    className="mt-1.5 w-full"
                  />
                </div>
              </div>

              {/* Question Types */}
              <div
                className="mt-5"
                role="group"
                aria-labelledby="question-formats-label"
                aria-describedby={questionTypesError ? "question-formats-feedback" : undefined}
              >
                <span id="question-formats-label" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Question Formats (required)
                </span>
                <div className="mt-2 flex flex-wrap gap-2">
                  {QUESTION_TYPE_OPTIONS.map((opt) => {
                    const active = questionTypes.includes(opt.value);
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleQuestionType(opt.value)}
                        className={cn(
                          "min-h-11 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors sm:min-h-0",
                          active
                            ? "border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/70 dark:text-indigo-300"
                            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400"
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                {questionTypesError && (
                  <p id="question-formats-feedback" className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                    {questionTypesError}
                  </p>
                )}
              </div>

              {/* Bloom's Taxonomy Selection */}
              <div className="mt-5">
                <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {mode === "educator"
                    ? "Bloom's Taxonomy Cognitive Levels"
                    : "Thinking Skills Covered"}
                </span>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {BLOOM_OPTIONS.map((bl) => {
                    const active = bloomLevels.includes(bl.value);
                    return (
                      <button
                        key={bl.value}
                        type="button"
                        onClick={() => toggleBloom(bl.value)}
                        className={cn(
                          "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                          active
                            ? "border-teal-500 bg-teal-50 text-teal-700 dark:border-teal-500 dark:bg-teal-950/70 dark:text-teal-300"
                            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400"
                        )}
                      >
                        {bl.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Difficulty Profile */}
              <div className="mt-5">
                <label
                  htmlFor="diff-select"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Difficulty Balance
                </label>
                <select
                  id="diff-select"
                  value={difficultyFocus}
                  onChange={(e) =>
                    setDifficultyFocus(
                      e.target.value as
                        | "balanced"
                        | "easy"
                        | "medium"
                        | "hard"
                        | "custom"
                    )
                  }
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                >
                  <option value="balanced">
                    Balanced (30% Easy · 50% Medium · 20% Hard)
                  </option>
                  <option value="easy">Foundational (Mostly Easy / Medium)</option>
                  <option value="medium">Standard (Mostly Medium)</option>
                  <option value="hard">Challenge (Mostly Medium / Hard)</option>
                  {mode === "educator" && (
                    <option value="custom">Custom Educator Difficulty Weights</option>
                  )}
                </select>
              </div>

              {/* Educator Custom Blueprint Sliders */}
              {mode === "educator" && (
                <div className="mt-5 space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                  <div className="text-xs font-semibold text-teal-700 dark:text-teal-300">
                    Educator Bloom&apos;s Blueprint Weights (%)
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    {BLOOM_OPTIONS.map((b) => (
                      <div key={b.value}>
                        <div className="flex justify-between text-[11px] text-slate-600 dark:text-slate-400">
                          <span>{b.label}</span>
                          <span className="font-mono">{bloomDist[b.value]}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={60}
                          step={5}
                          value={bloomDist[b.value]}
                          onChange={(e) =>
                            setBloomDist((prev) => ({
                              ...prev,
                              [b.value]: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-teal-600"
                        />
                      </div>
                    ))}
                  </div>

                  {difficultyFocus === "custom" && (
                    <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
                      <div className="mb-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Custom Difficulty Weights (%)
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {(["easy", "medium", "hard"] as const).map((lvl) => (
                          <div key={lvl}>
                            <label className="block text-[11px] capitalize text-slate-500">
                              {lvl}
                            </label>
                            <NumericInput
                              min={0}
                              max={100}
                              value={difficultyDist[lvl]}
                              onValueChange={(val) =>
                                setDifficultyDist((prev) => ({
                                  ...prev,
                                  [lvl]: val,
                                }))
                              }
                              className="mt-1 w-full px-2 py-1 text-xs"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="mt-6">
                <Button
                  type="submit"
                  disabled={!canGenerate}
                  variant={mode === "educator" ? "teal" : "primary"}
                  size="lg"
                  className="w-full"
                >
                  <Sparkles className="h-4 w-4" />
                  <span>
                    {mode === "educator"
                      ? "Generate Question Paper & Answer Key"
                      : "Start Practice Assessment"}
                  </span>
                </Button>
                {!metadata.success && (
                  <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                    {metadata.error.issues[0]?.message}
                  </p>
                )}
                <button
                  type="reset"
                  className="mt-3 text-sm font-medium text-slate-600 underline dark:text-slate-300"
                >
                  Reset form
                </button>
              </div>
            </Card>
          </div>
        </form>
      )}
    </AppShell>
  );
}

export default function CreateAssessmentPage() {
  const [formVersion, setFormVersion] = useState(0);
  return (
    <Suspense
      fallback={
        <AppShell title="Assessment Studio">
          <Skeleton className="h-96 w-full" />
        </AppShell>
      }
    >
      <CreateStudioContent key={formVersion} onReset={() => setFormVersion(version => version + 1)} />
    </Suspense>
  );
}
