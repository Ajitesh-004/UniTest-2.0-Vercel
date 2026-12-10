"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/components/providers/AuthProvider";
import { Button, Card } from "@/components/ui/Primitives";
import { Modal } from "@/components/ui/Modal";
import { AssignmentDetails } from "@/components/exams/StudentAssignedAssessments";
import { ExamAttemptPanel, examFetch, examPayload } from "@/components/exams/ExamAttemptPanel";
import { ExamResultPanel } from "@/components/exams/ExamResultPanel";
import type { ExamReceipt } from "@/lib/exams/completion-contracts";
import { enterExamFullscreen, examCapabilityError, examFullscreenConfirmed, exitExamFullscreen } from "@/lib/exams/integrity-browser";
import {
  examId, EXAM_CONSENT_VERSION, EXAM_RULES_VERSION, type AttemptStart, type StudentAssignment, type StudentExamAttempt,
} from "@/lib/exams/student-contracts";

function ExamContent() {
  const params = useSearchParams();
  const id = examId.safeParse(params.get("assignment"));
  const receipt = examId.safeParse(params.get("receipt"));
  const { user, authLoading } = useAuth();
  if (authLoading) return <p>Loading your account…</p>;
  if (user?.role !== "student" || !user.emailVerified) return <p>Assigned assessment unavailable.</p>;
  if (receipt.success) return <ExamResultPanel key={`${user.uid}:${receipt.data}`} id={receipt.data} />;
  if (!id.success) return <p>Assigned assessment unavailable.</p>;
  return <AssignedExam key={`${user.uid}:${id.data}`} id={id.data} />;
}

function AssignedExam({ id }: { id: string }) {
  const router = useRouter();
  const [assignment, setAssignment] = useState<StudentAssignment | null>(null);
  const [attempt, setAttempt] = useState<{ data: StudentExamAttempt; writer: string } | null>(null);
  const [blockedAttempt, setBlockedAttempt] = useState<StudentExamAttempt | null>(null);
  const [previousReceipt, setPreviousReceipt] = useState<ExamReceipt | null>(null);
  const [classroomId, setClassroomId] = useState("");
  const [agreeSharing, setAgreeSharing] = useState(false);
  const [agreeRules, setAgreeRules] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preflight, setPreflight] = useState(false);
  const [kind, setKind] = useState<"start" | "retake" | "recover">("start");
  const [clock, setClock] = useState(0);
  const [acknowledged, setAcknowledged] = useState(false);
  const starting = useRef(false);
  const [error, setError] = useState("");
  const pendingStart = useRef<AttemptStart | null>(null);
  const pendingRecovery = useRef<{ expectedEpoch: number; writerKey: string } | null>(null);
  const assignmentPath = `/assignments/${id}`;
  const showReceipt = useCallback((attemptId: string) => {
    router.replace(`/assigned-exams?receipt=${encodeURIComponent(attemptId)}`);
  }, [router]);

  useEffect(() => {
    if (!attempt) return;
    const current = window.location.href;
    const state = window.history.state;
    function keepAttempt(event: PopStateEvent) {
      event.stopImmediatePropagation();
      // Restore the entry without triggering a Next.js route transition.
      if (window.location.href !== current) History.prototype.pushState.call(window.history, state, "", current);
    }
    window.addEventListener("popstate", keepAttempt, true);
    return () => window.removeEventListener("popstate", keepAttempt, true);
  }, [attempt]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void (async () => {
      try {
        const { assignment } = await examFetch<{ assignment: StudentAssignment }>(assignmentPath, options);
        if (controller.signal.aborted) return;
        setAssignment(assignment);
        setClassroomId(assignment.boundClassroomId ?? assignment.classrooms[0]?.id ?? "");
        if (assignment.activeAttemptId) {
          try {
            const { attempt } = await examFetch<{ attempt: StudentExamAttempt }>(`/attempts/${assignment.activeAttemptId}`, options);
            if (!controller.signal.aborted && attempt.state !== "finalized") {
              setBlockedAttempt(attempt);
              return;
            }
          } catch {
            if (controller.signal.aborted) return;
          }
        }
        const { receipts } = await examFetch<{ receipts: { receipt: ExamReceipt }[] }>("/receipts", options);
        const previous = receipts.find(item => item.receipt.assignmentId === id);
        if (!controller.signal.aborted && previous) setPreviousReceipt(previous.receipt);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Assigned assessment unavailable.");
      }
    })();
    return () => controller.abort();
  }, [assignmentPath, id]);

  async function changeConsent(withdraw: boolean) {
    if (!assignment) return;
    setBusy(true);
    setError("");
    try {
      const expectedConsentId = assignment.consent?.id ?? null;
      await examFetch(`${assignmentPath}/consent`, examPayload(withdraw ? {
        action: "withdraw", classroomId, expectedConsentId,
      } : {
        action: "grant", classroomId, expectedConsentId, consentVersion: EXAM_CONSENT_VERSION,
        rulesVersion: EXAM_RULES_VERSION, acknowledgeSharing: agreeSharing, acknowledgeMonitoringAndDelay: agreeRules,
      }));
      const { assignment: refreshed } = await examFetch<{ assignment: StudentAssignment }>(assignmentPath);
      setAssignment(refreshed);
      setAgreeSharing(false);
      setAgreeRules(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update consent.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!blockedAttempt) return;
    const baseline = Date.parse(blockedAttempt.serverNow);
    const received = performance.now();
    const update = () => setClock(baseline + performance.now() - received);
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [blockedAttempt]);

  function begin(next: "start" | "retake" | "recover") {
    setKind(next);
    setAcknowledged(false);
    setError(examCapabilityError() ?? "");
    setPreflight(true);
  }

  async function openRecovery(data: StudentExamAttempt) {
    setAttempt(null);
    setBlockedAttempt({ ...data, answers: [], questions: [] });
    try {
      const { attempt } = await examFetch<{ attempt: StudentExamAttempt }>(`/attempts/${data.id}`);
      if (attempt.state === "finalized") showReceipt(data.id);
      else setBlockedAttempt(attempt);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Recovery status is unavailable.");
    }
  }

  async function start() {
    if (!assignment || !acknowledged || starting.current || (kind !== "recover" && !assignment.consent?.current)) return;
    starting.current = true;
    setBusy(true);
    setError("");
    try {
      await enterExamFullscreen();
      if (!examFullscreenConfirmed() || document.visibilityState !== "visible") {
        throw new Error("Keep the examination visible and in fullscreen before starting.");
      }
      const assertion = { rulesVersion: EXAM_RULES_VERSION, fullscreenConfirmed: true, visible: true };
      let attempt: StudentExamAttempt;
      let writer: string | null;
      if (kind === "recover" && blockedAttempt) {
        if (pendingRecovery.current?.expectedEpoch !== blockedAttempt.leaseEpoch) {
          pendingRecovery.current = { expectedEpoch: blockedAttempt.leaseEpoch, writerKey: crypto.randomUUID() };
        }
        const recovered = await examFetch<{ attempt: StudentExamAttempt }>(
          `/attempts/${blockedAttempt.id}/recover`, examPayload({ ...pendingRecovery.current, preflight: assertion }),
        );
        attempt = recovered.attempt;
        writer = pendingRecovery.current.writerKey;
      } else {
        const consentId = assignment.consent!.id;
        const retakeGrantId = kind === "retake" ? assignment.retake?.id : undefined;
        if (kind === "retake" && !retakeGrantId) throw new Error("The retake grant is unavailable.");
        if (pendingStart.current?.consentId !== consentId || pendingStart.current?.retakeGrantId !== retakeGrantId) {
          pendingStart.current = { classroomId, consentId, retakeGrantId, startKey: crypto.randomUUID(), writerKey: crypto.randomUUID() };
        }
        const started = await examFetch<{ attempt: StudentExamAttempt; writerAccepted: boolean }>(
          `${assignmentPath}/start`, examPayload({ ...pendingStart.current, preflight: assertion }),
        );
        attempt = started.attempt;
        writer = started.writerAccepted ? pendingStart.current.writerKey : null;
      }
      setPreflight(false);
      if (attempt.state === "finalized") {
        exitExamFullscreen();
        showReceipt(attempt.id);
      } else if (writer && attempt.state === "in_progress" && examFullscreenConfirmed() && document.visibilityState === "visible") {
        setBlockedAttempt(null);
        setAttempt({ data: attempt, writer });
      } else {
        setBlockedAttempt({ ...attempt, answers: [], questions: [] });
        exitExamFullscreen();
      }
    } catch (err) {
      exitExamFullscreen();
      setError(err instanceof Error ? err.message : "Could not start or recover the examination.");
    } finally {
      starting.current = false;
      setBusy(false);
    }
  }

  if (!assignment) return <p role={error ? "alert" : "status"}>{error || "Loading assigned assessment…"}</p>;
  if (attempt) return <ExamAttemptPanel key={`${attempt.data.id}:${attempt.data.leaseEpoch}`} initial={attempt.data}
    initialWriter={attempt.writer} onSubmitted={showReceipt} onRecover={() => { void openRecovery(attempt.data); }} />;
  const sharing = assignment.classrooms.find(room => room.id === classroomId)?.sharingEnabled;
  const recovery = blockedAttempt?.contact;
  const canRecover = Boolean(blockedAttempt && recovery && (blockedAttempt.recoveriesRemaining ?? 0) > 0 &&
    clock >= Date.parse(recovery.recoverAt) && clock < Date.parse(recovery.recoveryUntil));
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Card className="space-y-3 p-4 sm:p-6">
        <h2 className="break-words text-xl font-semibold">{assignment.title}</h2>
        <AssignmentDetails assignment={assignment} />
        {previousReceipt && (
          <Link href={`/assigned-exams?receipt=${encodeURIComponent(previousReceipt.attemptId)}`} prefetch={false}
            className="inline-flex min-h-11 items-center underline">View previous submission</Link>
        )}
      </Card>
      {blockedAttempt && (
        <Card className="space-y-2 p-4" role="status">
          <h2 className="font-semibold">Recover interrupted examination</h2>
          <p>Only acknowledged answers are restored. Recovery replaces the previous writer and keeps the original deadline.</p>
          <p>Server deadline: {new Date(blockedAttempt.deadlineAt).toLocaleString()}.</p>
          {recovery && clock > 0 && <p>{clock < Date.parse(recovery.recoverAt)
            ? `Recovery opens in ${Math.ceil((Date.parse(recovery.recoverAt) - clock) / 1000)}s.`
            : canRecover ? `Recovery cutoff in ${Math.ceil((Date.parse(recovery.recoveryUntil) - clock) / 1000)}s.`
              : "Recovery is unavailable. Check for a receipt after finalization."}</p>}
          <Button type="button" disabled={!canRecover || busy} onClick={() => begin("recover")}>Review rules and recover</Button>
        </Card>
      )}
      {!blockedAttempt && (assignment.status !== "closed" || assignment.retake) && (
        <Card className="space-y-4 p-4 sm:p-6">
          <h2 className="text-lg font-semibold">Examination rules and consent</h2>
          <p className="text-sm font-medium">Fullscreen and visibility monitoring are required throughout the examination.</p>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>Stay in fullscreen, in the examination tab and app. Exiting fullscreen or hiding the document automatically submits the attempt.</li>
            <li>Copy, cut and paste are restricted. Screenshots and recordings are prohibited. Browsers cannot reliably detect or prevent screen capture.</li>
            <li>Select answers for objective questions and type written answers. Camera and image uploads are unavailable in monitored exams.</li>
            <li>The first qualifying browser observation ends the attempt. Eligible incidents may be shared with authorized teachers under your consent.</li>
            <li>Technical interruptions are separate from integrity observations. Recover within the server window after a temporary interruption. A new retake requires teacher authorization.</li>
            <li>Student results are available only after at least 15 minutes have passed since submission, the exam window has ended, all active attempts and outstanding retakes are resolved, and grading is complete.</li>
          </ul>
          {!assignment.boundClassroomId && (
            <label className="block text-sm">Classroom for this assignment
              <select className="mt-1 block w-full rounded-lg border bg-transparent p-2 dark:border-slate-700"
                value={classroomId} onChange={event => setClassroomId(event.target.value)} disabled={busy}>
                {assignment.classrooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
              </select>
            </label>
          )}
          {!sharing && (
            <p className="text-sm">Allow assessment sharing for this classroom in <Link href="/classrooms" className="underline">My Classrooms</Link> before granting examination consent.</p>
          )}
          {!assignment.consent?.current && sharing && (
            <div className="space-y-3 text-sm">
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={agreeSharing}
                onChange={event => setAgreeSharing(event.target.checked)} />
                <span>I consent to participate through this classroom and share eligible participation records, submitted answers, grades, and integrity reports with its authorized teacher.</span>
              </label>
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={agreeRules}
                onChange={event => setAgreeRules(event.target.checked)} />
                <span>I acknowledge the examination rules, mandatory monitoring, and delayed result release.</span>
              </label>
              <Button type="button" disabled={busy || !agreeSharing || !agreeRules} onClick={() => void changeConsent(false)}>Grant exam consent</Button>
            </div>
          )}
          {assignment.status === "available" && assignment.consent?.current && assignment.remainingAttempts > 0 && (
            <Button type="button" disabled={busy || !!assignment.activeAttemptId} onClick={() => begin("start")}>Review rules and start</Button>
          )}
          {assignment.retake && assignment.consent?.current && (
            <Button type="button" disabled={busy || !!assignment.activeAttemptId} onClick={() => begin("retake")}>Start Retake</Button>
          )}
        </Card>
      )}
      {assignment.consent && (
        <div className="space-y-2">
          <p className="text-sm">Withdrawing exam consent blocks future teacher access in UniTest. It does not delete exam records or recall prior exports. You can continue an active attempt while enrolled in its classroom.</p>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void changeConsent(true)}>Withdraw exam consent</Button>
        </div>
      )}
      {!preflight && error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
      {preflight && (
        <Modal aria-labelledby="exam-preflight-title" onClose={() => { if (!busy) setPreflight(false); }}>
          <Card className="space-y-3 p-5">
            <h2 id="exam-preflight-title" className="font-semibold">Confirm examination rules</h2>
            <p className="text-sm">Stay in fullscreen. Exiting fullscreen or switching tabs or apps can automatically submit the attempt when the browser observes it. Copy, cut and paste are restricted. Screenshots and recordings are prohibited, and browsers cannot reliably detect them.</p>
            <p className="text-sm">Authorized teachers may receive an incident report under your consent. Contact your teacher after a technical interruption. Retakes require teacher authorization. Results are delayed.</p>
            <p className="text-sm">Select answers for objective questions and type written answers. Camera and image uploads are unavailable on all devices.</p>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} disabled={busy} />
              <span>I acknowledge the current rules, monitoring, automatic submission and delayed results.</span>
            </label>
            {error && <p className="text-sm text-rose-700 dark:text-rose-300" role="alert">{error}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" data-dialog-initial-focus disabled={busy} onClick={() => setPreflight(false)}>Cancel</Button>
              <Button type="button" disabled={busy || !acknowledged || Boolean(examCapabilityError())} onClick={start}>
                {busy ? "Initializing examination…" : kind === "recover" ? "Enter Fullscreen & Recover"
                  : kind === "retake" ? "Enter Fullscreen & Start Retake" : "Enter Fullscreen & Start Exam"}
              </Button>
            </div>
          </Card>
        </Modal>
      )}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">Return to Dashboard</Link>
    </div>
  );
}

export default function AssignedExamPage() {
  return (
    <main aria-label="Assigned examination" className="mx-auto min-h-dvh w-full max-w-3xl px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] sm:px-6">
      <Suspense fallback={<p>Loading assigned assessment…</p>}><ExamContent /></Suspense>
    </main>
  );
}
