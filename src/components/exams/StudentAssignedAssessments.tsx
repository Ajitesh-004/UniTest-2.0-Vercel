"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/components/providers/AuthProvider";
import { Card } from "@/components/ui/Primitives";
import type { StudentAssignment } from "@/lib/exams/student-contracts";
import type { ExamReceipt, ExamResultStatus } from "@/lib/exams/completion-contracts";

export const assignedExamApi = "/api/exams/student";

export const assignmentStatusLabel: Record<StudentAssignment["status"], string> = {
  upcoming: "Upcoming", available: "Available", in_progress: "In progress", closed: "Closed",
};

export function AssignmentDetails({ assignment }: { assignment: StudentAssignment }) {
  return (
    <div className="space-y-2 break-words text-sm">
      <p className="font-semibold">{assignment.teacherName} · {assignment.classrooms.map(room => room.name).join(", ")}</p>
      <p>{assignmentStatusLabel[assignment.status]} · {assignment.durationMinutes} min · {assignment.questionCount} questions · {assignment.maxMarks} marks</p>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div><dt>Available from</dt><dd>{new Date(assignment.availableAt).toLocaleString()}</dd></div>
        <div><dt>Closes at</dt><dd>{new Date(assignment.closesAt).toLocaleString()}</dd></div>
      </dl>
      <p>Remaining attempts: {assignment.remainingAttempts}</p>
      {assignment.retake && (
        <div className="space-y-1">
          <p className="font-semibold">Retake Available · {assignment.retake.remaining} additional attempt(s)</p>
          <p>Authorized deadline: {new Date(assignment.retake.expiresAt).toLocaleString()}</p>
          {assignment.retake.remarks && <p>{assignment.retake.remarks}</p>}
        </div>
      )}
      {assignment.instructions && <p className="whitespace-pre-wrap">{assignment.instructions}</p>}
    </div>
  );
}

export function StudentAssignedAssessments() {
  const { user } = useAuth();
  if (user?.role !== "student" || !user.emailVerified) return null;
  return <StudentAssignmentsList key={user.uid} />;
}

function StudentAssignmentsList() {
  const [assignments, setAssignments] = useState<StudentAssignment[] | null>(null);
  const [receipts, setReceipts] = useState<{ receipt: ExamReceipt; grading: ExamResultStatus["grading"]; released: boolean;
    score?: { awarded: number; possible: number } | null }[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`${assignedExamApi}/assignments`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) return;
        const { assignments } = await response.json() as { assignments: StudentAssignment[] };
        if (!controller.signal.aborted) setAssignments(assignments);
      }).catch(() => {});
    void fetch(`${assignedExamApi}/receipts`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (response.ok && !controller.signal.aborted) setReceipts((await response.json()).receipts);
      }).catch(() => {});
    return () => controller.abort();
  }, []);
  if (!assignments) return null;
  return (
    <section aria-labelledby="assigned-assessments-heading" className="mb-6">
      <Card className="p-4 sm:p-5">
        <h2 id="assigned-assessments-heading" className="mb-3 text-lg font-semibold">Assigned Assessments</h2>
        {!assignments.length && <p className="text-sm">No assigned assessments from your classrooms.</p>}
        <ul className="space-y-4">
          {assignments.map(assignment => (
            <li key={assignment.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <h3 className="mb-2 break-words font-semibold">{assignment.title}</h3>
              <AssignmentDetails assignment={assignment} />
              {receipts.find(item => item.receipt.assignmentId === assignment.id && item.score)?.score && (() => {
                const score = receipts.find(item => item.receipt.assignmentId === assignment.id && item.score)?.score;
                return score && <p className="mt-2 text-sm">Latest released score: {score.awarded} / {score.possible}</p>;
              })()}
              <Link href={`/assigned-exams?assignment=${encodeURIComponent(assignment.id)}`} prefetch={false}
                className="mt-3 inline-flex min-h-11 items-center font-medium text-indigo-700 underline dark:text-indigo-300">
                {assignment.status === "in_progress" ? "Open attempt" : "View assessment"}
              </Link>
            </li>
          ))}
        </ul>
        {receipts.length > 0 && (
          <div className="mt-5 space-y-2">
            <h3 className="font-semibold">Submitted examinations</h3>
            {receipts.map(({ receipt, released, grading }) => (
              <Link key={receipt.attemptId} href={`/assigned-exams?receipt=${encodeURIComponent(receipt.attemptId)}`} prefetch={false}
                className="block min-h-11 break-words text-sm underline">
                {receipt.title} · {released ? "Results Available" : grading === "needs_review" ? "Evaluation needs review" : "Results Pending"}
              </Link>
            ))}
          </div>
        )}
      </Card>
    </section>
  );
}
