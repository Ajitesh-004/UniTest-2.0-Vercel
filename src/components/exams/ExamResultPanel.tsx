"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { McqResultAnswers } from "@/components/assessment/McqResultAnswers";
import { Card } from "@/components/ui/Primitives";
import type { ExamReceipt, ExamResult, ExamResultStatus } from "@/lib/exams/completion-contracts";
import { examFetch } from "./ExamAttemptPanel";
import { assignedExamApi } from "./StudentAssignedAssessments";
import { requestExamWork } from "./exam-work-client";

const reasons: Record<ExamReceipt["reason"], string> = {
  normal: "Submitted by you", deadline: "Time expired", assignment_closed: "Assignment closed",
  integrity: "Integrity policy", interruption: "Technical interruption", enrollment_ended: "Enrollment ended",
  administrative: "Administratively finalized",
};
export const gradingLabel: Record<ExamResultStatus["grading"], string> = {
  queued: "Evaluation queued", running: "Evaluation in progress", retry: "Evaluation retry scheduled",
  graded: "Evaluation complete", needs_review: "Evaluation needs review",
};

export function ExamResultPanel({ id }: { id: string }) {
  const [status, setStatus] = useState<ExamResultStatus | null>(null);
  const [result, setResult] = useState<ExamResult | null>(null);
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState<number | null>(null);
  const path = `/attempts/${id}/result`;

  useEffect(() => {
    const control = new AbortController();
    let timer = 0;
    let delay = 5_000;
    async function processReceipt() {
      if (document.hidden || control.signal.aborted) return null;
      // Keep the receipt readable when the optional processing request fails.
      return requestExamWork({ attemptId: id }, control.signal).catch(() => null);
    }
    async function refresh() {
      let wait = delay;
      try {
        const { status } = await examFetch<{ status: ExamResultStatus }>(`${path}/status`, { signal: control.signal });
        if (control.signal.aborted) return;
        setStatus(status);
        setError("");
        if (status.release === "released") {
          const { result } = await examFetch<{ result: ExamResult }>(`${path}/details`, { signal: control.signal });
          if (!control.signal.aborted) setResult(result);
          await processReceipt();
          return;
        }
        if (status.grading === "queued" || status.grading === "retry" || status.grading === "running") {
          const response = await processReceipt();
          const retryAfter = Number(response?.headers.get("Retry-After"));
          if (response?.status === 429 && Number.isFinite(retryAfter)) wait = Math.max(wait, retryAfter * 1_000);
        }
        if (status.earliestAt) wait = Math.min(wait, Math.max(1_000, Date.parse(status.earliestAt) - Date.parse(status.serverNow)));
      } catch (err) {
        if (!control.signal.aborted) setError(err instanceof Error ? err.message : "Examination status unavailable.");
      }
      if (!control.signal.aborted) {
        timer = window.setTimeout(refresh, wait);
        delay = Math.min(delay * 2, 60_000);
      }
    }
    void refresh();
    return () => { control.abort(); window.clearTimeout(timer); };
  }, [id, path]);

  useEffect(() => {
    if (!status?.earliestAt || status.release !== "locked") return;
    const end = Date.parse(status.earliestAt) - Date.parse(status.serverNow);
    const start = performance.now();
    const update = () => setSeconds(Math.max(0, Math.ceil((end - (performance.now() - start)) / 1000)));
    const tick = window.setInterval(update, 250);
    return () => window.clearInterval(tick);
  }, [status]);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Card className="space-y-2 p-4 sm:p-6">
        {status ? (
          <>
            <h2 className="text-xl font-semibold">{status.receipt.reason === "integrity"
              ? "Examination Auto-Submitted" : "Assessment Submitted Successfully"}</h2>
            <p className="break-words font-medium">{status.receipt.title}</p>
            <p>Submitted {new Date(status.receipt.submittedAt).toLocaleString()} · {reasons[status.receipt.reason]}</p>
            {status.incident && (
              <div className="space-y-1 text-sm">
                <p>{status.incident.reason}</p>
                <p>Elapsed time: {Math.floor(status.incident.elapsedSeconds / 60)}m {status.incident.elapsedSeconds % 60}s · {status.incident.savedAnswerCount} answers saved</p>
                <p>Contact your teacher if this was accidental or caused by a technical interruption.</p>
              </div>
            )}
            <p>{gradingLabel[status.grading]}</p>
            <p role="status">{status.release === "released" ? "Results Available" : status.release === "locked" ? "Results Locked" : "Results Pending"}</p>
            {status.earliestAt && status.release === "locked" && (
              <p>Earliest possible release {new Date(status.earliestAt).toLocaleString()}
                {seconds !== null && seconds > 0 ? ` · ${Math.floor(seconds / 60)}m ${seconds % 60}s` : ""}</p>
            )}
            {status.grading === "needs_review" && <p>Your submission is saved. Results will remain pending while the evaluation is reviewed.</p>}
          </>
        ) : <p>Loading submission status…</p>}
        {error && <p role="alert">{error}</p>}
        <Link href="/dashboard" className="inline-flex min-h-11 items-center underline">Return to Dashboard</Link>
      </Card>
      {result && (
        <>
          <Card className="space-y-2 p-4 sm:p-6">
            <h2 className="text-xl font-semibold">Examination Result</h2>
            <p>{result.awardedMarks} / {result.totalMarks} marks</p>
            <a href={`${assignedExamApi}${path}/export`} className="inline-flex min-h-11 items-center underline">Download result</a>
          </Card>
          {result.questions.map((question, index) => (
            <Card key={question.id} className="space-y-2 break-words p-4 sm:p-6">
              <h3 className="font-semibold">{index + 1}. {question.text}</h3>
              <p className="capitalize">{question.evaluation.correctness} · {question.evaluation.marksAwarded} / {question.evaluation.maxMarks} marks</p>
              {question.options.length > 0
                ? <McqResultAnswers question={question} evaluation={question.evaluation} />
                : <><p>Your answer: {question.evaluation.studentResponse || "Unanswered"}</p><p>Model answer: {question.correctAnswer}</p></>}
              <p>{question.evaluation.constructiveFeedback}</p>
              <p>{question.evaluation.explanation}</p>
            </Card>
          ))}
          {result.revision.length > 0 && (
            <Card className="space-y-2 p-4 sm:p-6">
              <h3 className="font-semibold">Revision recommendations</h3>
              <ul className="list-disc space-y-1 pl-5">{result.revision.map(item => <li key={item.questionId}>{item.recommendation}</li>)}</ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
