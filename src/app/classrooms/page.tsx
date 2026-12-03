"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Loader2,
  LogOut,
  PlusCircle,
  ShieldCheck,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/components/providers/AuthProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import { Button, Card, Skeleton } from "@/components/ui/Primitives";

export default function StudentClassroomsPage() {
  const { user, authLoading } = useAuth();
  const { toast } = useToast();
  const {
    studentEnrollments: enrollments,
    classroomsLoaded,
    refreshClassrooms,
  } = useWorkspace();

  const [code, setCode] = useState("");
  const [shareAssessments, setShareAssessments] = useState(true);
  const [joining, setJoining] = useState(false);
  const [leavingId, setLeavingId] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && user?.role === "student") {
      void refreshClassrooms();
    }
  }, [authLoading, user?.role, refreshClassrooms]);

  if (authLoading || (!classroomsLoaded && enrollments.length === 0)) {
    return (
      <AppShell title="My Classrooms">
        <Skeleton className="h-64 w-full" />
      </AppShell>
    );
  }

  if (!user) {
    return (
      <AppShell
        title="My Classrooms"
        subtitle="Sign in with a Student account to join your teacher's classroom"
      >
        <Card className="p-10 text-center">
          <Users className="mx-auto h-10 w-10 text-indigo-500" />
          <h2 className="mt-3 text-lg font-semibold text-slate-900 dark:text-white">
            Student Sign-In Required
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600 dark:text-slate-400">
            Create or sign in to a Student account to join classrooms using your
            teacher&apos;s enrollment code.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Link href="/login?next=%2Fclassrooms">
              <Button variant="primary">Sign In</Button>
            </Link>
            <Link href="/signup">
              <Button variant="outline">Create Student Account</Button>
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || joining) return;
    setJoining(true);
    try {
      const res = await fetch("/api/classrooms/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentCode: code.trim().toUpperCase(),
          shareAssessments,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not join classroom.");

      setCode("");
      await refreshClassrooms();
      toast({
        title: `Joined ${data.enrollment.classroomName}`,
        description: `Instructor: ${data.enrollment.teacherName}`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Enrollment failed",
        description: err instanceof Error ? err.message : "Check code and retry.",
        variant: "error",
      });
    } finally {
      setJoining(false);
    }
  };

  const handleLeave = async (classroomId: string) => {
    setLeavingId(classroomId);
    try {
      const res = await fetch("/api/classrooms/leave", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ classroomId }),
      });
      if (res.ok) {
        await refreshClassrooms();
        toast({
          title: "Left classroom",
          description: "Teacher access to your shared progress has been revoked.",
          variant: "info",
        });
      }
    } finally {
      setLeavingId(null);
    }
  };

  return (
    <AppShell
      title="My Classrooms"
      subtitle="Join learning groups and control which teachers can view your academic progress"
    >
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-5">
          <Card className="p-6">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Join a Classroom
            </h2>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Enter the classroom enrollment code shared by your teacher.
            </p>

            <form onSubmit={handleJoin} className="mt-4 space-y-4">
              <div>
                <label
                  htmlFor="join-classroom-code"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Classroom Enrollment Code
                </label>
                <input
                  id="join-classroom-code"
                  type="text"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm uppercase text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>

              <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                <input
                  type="checkbox"
                  checked={shareAssessments}
                  onChange={(e) => setShareAssessments(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-indigo-600"
                />
                <span className="leading-relaxed text-slate-600 dark:text-slate-300">
                  Allow this classroom&apos;s teacher to view my shared assessment scores,
                  completion dates, and topic mastery.
                </span>
              </label>

              <Button
                type="submit"
                variant="primary"
                disabled={joining}
                className="w-full"
              >
                {joining ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <PlusCircle className="h-4 w-4" />
                )}
                <span>Join Classroom</span>
              </Button>
            </form>
          </Card>

          <Card className="p-5">
            <div className="flex items-center gap-2 text-xs font-bold text-teal-700 dark:text-teal-400">
              <ShieldCheck className="h-4 w-4" />
              <span>Your Data Sharing Scope</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              Teachers can only see shared assessment results and topic mastery for
              students currently enrolled in their classroom. Private self-practice
              sessions and AI Learning Tutor conversations are{" "}
              <strong>never</strong> visible to teachers.
            </p>
          </Card>
        </div>

        <div className="lg:col-span-7">
          <Card className="p-6">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Enrolled Classrooms ({enrollments.length})
            </h2>

            {enrollments.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
                You haven&apos;t joined any classrooms yet.
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {enrollments.map((enr) => (
                  <div
                    key={enr.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/70 sm:flex-row sm:items-center"
                  >
                    <div>
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                        {enr.subject}
                      </span>
                      <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                        {enr.classroomName}
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        Teacher: <strong>{enr.teacherName}</strong> · Joined{" "}
                        {new Date(enr.joinedAt).toLocaleDateString()}
                      </p>
                      <div className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="h-3 w-3" />
                        <span>
                          {enr.shareAssessments
                            ? "Sharing assessment progress"
                            : "Progress sharing paused"}
                        </span>
                      </div>
                    </div>

                    <Button
                      variant="outline"
                      size="sm"
                      disabled={leavingId === enr.classroomId}
                      onClick={() => handleLeave(enr.classroomId)}
                    >
                      <LogOut className="h-3.5 w-3.5 text-rose-500" />
                      <span>Leave</span>
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
