"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  Loader2,
  LogOut,
  PlusCircle,
  ShieldCheck,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { StudentAssignedAssessments } from "@/components/exams/StudentAssignedAssessments";
import { useAuth } from "@/components/providers/AuthProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import { Button, Card, Skeleton } from "@/components/ui/Primitives";
import { CLASSROOM_CONSENT_POLICY_VERSION, CLASSROOM_SHARING_DESCRIPTION } from "@/lib/classrooms/consent";
import type { Classroom, Enrollment } from "@/lib/schemas";


export default function StudentClassroomsPage() {
  const { user, authLoading } = useAuth();
  const { toast } = useToast();
  const {
    studentEnrollments: enrollments,
    classroomsLoaded,
    refreshClassrooms,
  } = useWorkspace();

  const [code, setCode] = useState("");
  const [review, setReview] = useState<Pick<Classroom, "id" | "name" | "teacherName" | "subject"> | null>(null);
  const [consentBusyId, setConsentBusyId] = useState<string | null>(null);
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
    if (!code.trim() || joining || !user.emailVerified) return;
    setJoining(true);
    try {
      const res = await fetch("/api/classrooms/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentCode: code.trim().toUpperCase(),
          ...(review
            ? { action: "join", classroomId: review.id, confirmed: true }
            : { action: "review" }),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not join classroom.");

      if (!review) {
        setReview(data.classroom);
        return;
      }
      setReview(null);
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

  const updateConsent = async (enrollment: Enrollment, granted: boolean) => {
    setConsentBusyId(enrollment.id);
    try {
      const res = await fetch("/api/classrooms/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          classroomId: enrollment.classroomId,
          enrollmentId: enrollment.id,
          expectedConsentId: enrollment.consent?.id ?? null,
          policyVersion: CLASSROOM_CONSENT_POLICY_VERSION,
          granted,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not update sharing.");
      toast({ title: granted ? "Classroom sharing enabled" : "Classroom sharing withdrawn", variant: "success" });
    } catch (error) {
      toast({ title: "Sharing update failed", description: error instanceof Error ? error.message : "Try again.", variant: "error" });
    } finally {
      await refreshClassrooms();
      setConsentBusyId(null);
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
      <StudentAssignedAssessments />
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
                  maxLength={9}
                  disabled={joining || !user.emailVerified}
                  onChange={(e) => {
                    setReview(null);
                    setCode(e.target.value.toUpperCase());
                  }}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm uppercase text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>

              {!user.emailVerified && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  <Link className="underline" href="/profile">Verify your email</Link> to join a classroom.
                </p>
              )}
              {review && (
                <div role="status" className="space-y-1 rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-700">
                  <p className="font-semibold">{review.name} · {review.subject}</p>
                  <p className="text-xs">Teacher {review.teacherName}</p>
                  <p className="text-xs">Confirm to add your name to this classroom’s roster. Assessment sharing starts off and can be enabled separately.</p>
                </div>
              )}

              <Button
                type="submit"
                variant="primary"
                disabled={joining || !user.emailVerified || !code.trim()}
                className="w-full"
              >
                {joining ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <PlusCircle className="h-4 w-4" />
                )}
                <span>{review ? "Confirm and join" : "Review classroom"}</span>
              </Button>
            </form>
          </Card>

          <Card className="p-5">
            <div className="flex items-center gap-2 text-xs font-bold text-teal-700 dark:text-teal-400">
              <ShieldCheck className="h-4 w-4" />
              <span>Your Data Sharing Scope</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              {CLASSROOM_SHARING_DESCRIPTION}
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
                {enrollments.map((enr) => {
                  const sharing = enr.consent?.granted === true && enr.consent.policyVersion === CLASSROOM_CONSENT_POLICY_VERSION;
                  return (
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
                        <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400">
                          {sharing ? "Assessment sharing on" : "Assessment sharing off"}
                        </p>
                        {!sharing && (
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{CLASSROOM_SHARING_DESCRIPTION}</p>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={consentBusyId !== null || leavingId !== null || (!sharing && !user.emailVerified)}
                          onClick={() => updateConsent(enr, !sharing)}
                        >
                          {sharing ? "Withdraw sharing" : "Allow sharing"}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={leavingId !== null || consentBusyId !== null}
                          onClick={() => handleLeave(enr.classroomId)}
                        >
                          <LogOut className="h-3.5 w-3.5 text-rose-500" />
                          <span>Leave</span>
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
