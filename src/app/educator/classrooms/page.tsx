"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  Copy,
  Loader2,
  PlusCircle,
  ShieldAlert,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { SharedPracticeHistory, TeacherExaminations } from "@/components/exams/TeacherExaminations";
import { useAuth } from "@/components/providers/AuthProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import {
  Button,
  Card,
  Skeleton,
} from "@/components/ui/Primitives";
import type { ClassroomPerformanceOverview } from "@/lib/classrooms/service";
import { cn } from "@/lib/utils";

export default function EducatorClassroomsPage() {
  const { user, authLoading } = useAuth();
  const { toast } = useToast();
  const {
    teacherClassrooms: classrooms,
    classroomsLoaded,
    refreshClassrooms,
  } = useWorkspace();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadedAnalytics, setAnalytics] =
    useState<ClassroomPerformanceOverview | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const analytics = loadedAnalytics?.classroom.id === selectedId &&
    loadedAnalytics?.classroom.teacherId === user?.uid ? loadedAnalytics : null;
  const [detailError, setDetailError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [subject, setSubject] = useState("Computer Science");
  const [academicLevel, setAcademicLevel] = useState("Undergraduate");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && user?.role === "teacher") {
      void refreshClassrooms();
    }
  }, [authLoading, user?.role, refreshClassrooms]);

  useEffect(() => {
    if (!selectedId && classrooms[0]) {
      setSelectedId(classrooms[0].id);
    }
  }, [classrooms, selectedId]);

  useEffect(() => {
    setAnalytics(null);
    setDetailError(null);
    if (!selectedId || user?.role !== "teacher" || !user.emailVerified) return;

    let request: AbortController | undefined;
    const refreshDetail = async () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setAnalytics(null);
      setDetailError(null);
      setLoadingDetail(true);
      try {
        const response = await fetch(`/api/classrooms/${encodeURIComponent(selectedId)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load classroom analytics.");
        if (!controller.signal.aborted) setAnalytics(data as ClassroomPerformanceOverview);
      } catch (error) {
        if (!controller.signal.aborted) {
          setDetailError(error instanceof Error ? error.message : "Could not load classroom analytics.");
        }
      } finally {
        if (!controller.signal.aborted) setLoadingDetail(false);
      }
    };
    void refreshDetail();
    window.addEventListener("focus", refreshDetail);
    return () => {
      request?.abort();
      window.removeEventListener("focus", refreshDetail);
    };
  }, [selectedId, user?.uid, user?.role, user?.emailVerified]);

  if (authLoading || (!classroomsLoaded && classrooms.length === 0)) {
    return (
      <AppShell title="Classrooms & Student Performance">
        <Skeleton className="h-80 w-full" />
      </AppShell>
    );
  }

  // Require a verified email for classroom management
  if (user && user.role === "teacher" && !user.emailVerified) {
    return (
      <AppShell
        title="Classrooms & Student Performance"
        subtitle="Verify your email to manage classrooms"
      >
        <Card className="border-amber-200 bg-amber-50/40 p-8 text-center dark:border-amber-800/70 dark:bg-amber-950/20">
          <ShieldAlert className="mx-auto h-10 w-10 text-amber-500" />
          <h2 className="mt-3 text-lg font-bold text-slate-900 dark:text-white">
            Verify Your Email to Manage Classrooms
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            Verify your email before creating classrooms or viewing student results shared with you.
          </p>
          <div className="mt-6">
            <Link href="/profile">
              <Button variant="teal" size="lg">
                Verify Email on Profile →
              </Button>
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  const handleCreateClassroom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !subject.trim()) return;
    setCreating(true);
    try {
      const res = await fetch("/api/classrooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          subject: subject.trim(),
          academicLevel,
          description: description.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to create classroom.");

      setName("");
      setDescription("");
      await refreshClassrooms();
      setSelectedId(data.classroom.id);
      toast({
        title: "Classroom created",
        description: `Enrollment Code: ${data.classroom.enrollmentCode}`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Creation failed",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "error",
      });
    } finally {
      setCreating(false);
    }
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      // Ignore
    }
  };

  return (
    <AppShell
      title="Classrooms & Student Analytics"
      subtitle="Create learning groups, share enrollment codes, and monitor authorized student progress"
    >
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left Column: Create Classroom & Classroom Selector */}
        <div className="space-y-6 lg:col-span-4">
          <Card className="p-5">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Create New Classroom
            </h2>
            <form onSubmit={handleCreateClassroom} className="mt-3 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Classroom / Course Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., CS201 — Data Structures (Fall)"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Subject
                  </label>
                  <input
                    type="text"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Level
                  </label>
                  <select
                    value={academicLevel}
                    onChange={(e) => setAcademicLevel(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="Middle School">Middle School</option>
                    <option value="High School">High School</option>
                    <option value="Undergraduate">Undergraduate</option>
                    <option value="Graduate">Graduate</option>
                  </select>
                </div>
              </div>

              <Button
                type="submit"
                variant="teal"
                size="sm"
                disabled={creating}
                className="w-full"
              >
                {creating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlusCircle className="h-3.5 w-3.5" />
                )}
                <span>Create Classroom</span>
              </Button>
            </form>
          </Card>

          {/* Teacher's Classrooms List */}
          <Card className="p-5">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Your Classrooms ({classrooms.length})
            </h2>
            {classrooms.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Create your first classroom above to generate a student enrollment code.
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {classrooms.map((cls) => {
                  const active = cls.id === selectedId;
                  return (
                    <div
                      key={cls.id}
                      className={cn(
                        "rounded-xl border p-3 transition-all",
                        active
                          ? "border-teal-500 bg-teal-50/50 dark:border-teal-500 dark:bg-teal-950/30"
                          : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedId(cls.id)}
                        className="w-full text-left"
                      >
                        <div className="text-[11px] font-semibold text-teal-600 dark:text-teal-400">
                          {cls.subject} · {cls.studentCount} Enrolled
                        </div>
                        <div className="mt-0.5 text-xs font-bold text-slate-900 dark:text-white">
                          {cls.name}
                        </div>
                      </button>

                      <div className="mt-2 flex items-center justify-between border-t border-slate-200/80 pt-2 text-[11px] dark:border-slate-800">
                        <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                          Code: {cls.enrollmentCode}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyCode(cls.enrollmentCode)}
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                        >
                          {copiedCode === cls.enrollmentCode ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-500" />
                              <span className="text-emerald-500">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        {/* Right Column: Selected Classroom Performance Overview & Students */}
        <div className="space-y-6 lg:col-span-8">
          <TeacherExaminations key={user?.uid} classrooms={classrooms} />
          {!selectedId ? (
            <Card className="p-10 text-center">
              <Users className="mx-auto h-10 w-10 text-slate-400" />
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                Select or create a classroom to inspect enrolled students and class-wide
                performance trends.
              </p>
            </Card>
          ) : detailError ? (
            <Card className="p-6"><p role="alert" className="text-sm">{detailError}</p></Card>
          ) : loadingDetail || !analytics ? (
            <Skeleton className="h-80 w-full" />
          ) : (
            <>
              {/* Class Summary KPIs */}
              <div className="grid gap-4 sm:grid-cols-3">
                <Card className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Enrolled Students
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold text-slate-900 dark:text-white">
                    {analytics.summary.enrolledCount}
                  </div>
                </Card>

                <Card className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Shared Completions
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold text-slate-900 dark:text-white">
                    {analytics.summary.totalSharedCompletions}
                  </div>
                </Card>

                <Card className="p-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Class Average Score
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold text-teal-600 dark:text-teal-400">
                    {analytics.summary.classAverageScore !== null
                      ? `${analytics.summary.classAverageScore}%`
                      : "—"}
                  </div>
                </Card>
              </div>

              {/* Enrolled Student Roster & Shared Academic Progress */}
              <Card className="p-6">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Enrolled Students ({analytics.students.length})
                </h3>
                {analytics.students.length === 0 ? (
                  <div className="mt-4 rounded-xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-600 dark:border-slate-700 dark:text-slate-400">
                    Share enrollment code{" "}
                    <strong className="font-mono text-indigo-600 dark:text-indigo-400">
                      {analytics.classroom.enrollmentCode}
                    </strong>{" "}
                    with your students so they can join from their Classrooms tab.
                  </div>
                ) : (
                  <div className="mt-4 space-y-4">
                    {analytics.students.map((st) => (
                      <div
                        key={st.studentId}
                        className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/70"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="text-sm font-bold text-slate-900 dark:text-white">
                              {st.studentName}
                            </div>
                            <div className="text-xs text-slate-500 dark:text-slate-400">
                              Joined{" "}
                              {new Date(st.joinedAt).toLocaleDateString()}
                            </div>
                          </div>

                          {st.sharingEnabled ? (
                            <div className="text-right font-mono text-xs">
                              <div className="font-bold text-slate-900 dark:text-white">
                                Avg Score:{" "}
                                {st.averageScore !== null
                                  ? `${st.averageScore}%`
                                  : "—"}
                              </div>
                              <div className="text-slate-500">
                                {st.completedCount} Shared Assessment(s)
                              </div>
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-0.5 text-[11px] text-slate-600 dark:border-slate-700 dark:text-slate-400">
                              <AlertTriangle className="h-3 w-3" /> Sharing off
                            </span>
                          )}
                        </div>

                        {st.sharingEnabled && <SharedPracticeHistory classroomId={analytics.classroom.id} enrollmentId={st.studentId} />}
                        {st.recentResults.length > 0 && (
                          <div className="mt-3 border-t border-slate-200 pt-2.5 text-xs dark:border-slate-800">
                            <span className="font-semibold text-slate-700 dark:text-slate-300">Recent shared submissions</span>
                            <div className="mt-1.5 space-y-1">
                              {st.recentResults.slice(0, 3).map((r) => (
                                <div
                                  key={r.id}
                                  className="flex flex-wrap items-center justify-between text-slate-600 dark:text-slate-400"
                                >
                                  <span className="truncate pr-2">
                                    {r.assessmentTitle}
                                  </span>
                                  <span className="font-mono">
                                    {r.percentage}% ({r.totalMarksAwarded}/
                                    {r.totalMaxMarks}) ·{" "}
                                    {new Date(r.submittedAt).toLocaleDateString()}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}
