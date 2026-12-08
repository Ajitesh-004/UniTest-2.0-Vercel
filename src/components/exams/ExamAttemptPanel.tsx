"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ExamSaveQueue } from "@/lib/exams/autosave-queue";
import { EXAM_CONTACT_MS, type ExamContact } from "@/lib/exams/recovery-contracts";
import { Button, Card } from "@/components/ui/Primitives";
import { Modal } from "@/components/ui/Modal";
import type { ExamReceipt } from "@/lib/exams/completion-contracts";
import type { IntegrityEvent, IntegrityIncident } from "@/lib/exams/integrity-contracts";
import { createIntegrityMonitor, exitExamFullscreen, type IntegrityPhase } from "@/lib/exams/integrity-browser";
import { deliverExamIncident } from "@/lib/exams/integrity-delivery";
import type { ExamAnswer, StudentExamAttempt } from "@/lib/exams/student-contracts";
import { assignedExamApi } from "./StudentAssignedAssessments";

export class ExamRequestError extends Error {
  constructor(message: string, readonly code?: string, readonly currentRevision?: number) {
    super(message);
  }
}

export async function examFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${assignedExamApi}${path}`, { ...options, cache: "no-store" });
  const payload = await response.json();
  if (!response.ok) throw new ExamRequestError(payload.error || "Could not load the examination.", payload.code, payload.currentRevision);
  return payload as T;
}

export function examPayload(body: object, method: "POST" | "PATCH" = "POST"): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

const blank: ExamAnswer = { kind: "blank" };

function inExamContent(event: Event) {
  const inside = (target: EventTarget | null) => {
    const node = target instanceof Node ? target : null;
    const element = node instanceof Element ? node : node?.parentElement;
    return Boolean(element?.closest("[data-exam-content]"));
  };
  return inside(event.target) ||
    (["copy", "cut"].includes(event.type) && inside(document.getSelection()?.anchorNode ?? null));
}

async function withRequestTimeout<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = window.setTimeout(abort, 4_000);
  try { return await work(controller.signal); }
  finally { window.clearTimeout(timer); signal.removeEventListener("abort", abort); }
}

export function ExamAttemptPanel({ initial, initialWriter, onSubmitted, onRecover }: {
  initial: StudentExamAttempt;
  initialWriter: string;
  onSubmitted: (attemptId: string) => void;
  onRecover: (attemptId: string) => void;
}) {
  const attempt = initial;
  const writer = initialWriter;
  const [questionIndex, setQuestionIndex] = useState(0);
  const [queue] = useState(() => new ExamSaveQueue(initial.answerRevision, initial.answers));
  const [, redraw] = useState(0);
  const [saving, setSaving] = useState(false);
  const saveJob = useRef<Promise<boolean> | null>(null);
  const attachments = initial.attachments ?? [];
  const [connected, setConnected] = useState(true);
  const disconnected = useRef(false);
  const [contact, setContact] = useState(initial.contact);
  const contactTiming = useRef<{ contact: ExamContact; received: number } | null>(null);
  const heartbeatHandler = useRef<() => void>(() => {});
  const saveTimer = useRef(0);
  const heartbeatBusy = useRef(false);
  const lastContact = useRef(0);
  const nextRetry = useRef(0);
  const failures = useRef(0);
  const [lastSaved, setLastSaved] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [phase, setPhase] = useState<IntegrityPhase>("initializing");
  const [pendingKind, setPendingKind] = useState<"normal" | "integrity" | null>(null);
  const [retryingIncident, setRetryingIncident] = useState(false);
  const monitor = useRef<ReturnType<typeof createIntegrityMonitor> | null>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const incidentHandler = useRef<(event: IntegrityEvent) => void>(() => {});
  const content = useRef<HTMLDivElement | null>(null);
  const submitting = useRef(false);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState(() => Date.parse(initial.deadlineAt) - Date.parse(initial.serverNow));
  const endpoint = `/attempts/${attempt.id}`;

  useEffect(() => {
    const duration = Date.parse(attempt.deadlineAt) - Date.parse(attempt.serverNow);
    const anchor = performance.now();
    const timer = window.setInterval(() => setRemaining(Math.max(0, duration - (performance.now() - anchor))), 250);
    return () => window.clearInterval(timer);
  }, [attempt.deadlineAt, attempt.serverNow]);

  const question = attempt.questions[questionIndex];
  const saved = question && (queue.saved.get(question.id) ?? blank);
  const draft = question ? queue.dirty.get(question.id) : undefined;
  const choice = draft ?? saved ?? blank;
  const answered = attempt.questions.filter(item => {
    const answer = queue.saved.get(item.id);
    return attachments.includes(item.id) || answer?.kind === "option" || (answer?.kind === "text" && answer.text.trim());
  }).length;
  const open = attempt.state === "in_progress" && remaining > 0;
  const active = open && phase === "active" && connected;
  const canEdit = active && !busy;
  const observed = contactTiming.current;
  const serverNow = observed ? Date.parse(observed.contact.serverNow) + performance.now() - observed.received : null;
  const recoverySeconds = contact && serverNow !== null ? Math.max(0, Math.ceil((Date.parse(contact.recoveryUntil) - serverNow) / 1000)) : null;
  const expired = (!open && (attempt.state === "in_progress" || attempt.state === "expired" || attempt.state === "finalized")) ||
    (contact?.state === "interrupted" && recoverySeconds === 0);

  useEffect(() => {
    if (!expired) return;
    const control = new AbortController();
    void examFetch(`${endpoint}/result/status`, { signal: control.signal })
      .then(() => { if (!control.signal.aborted) onSubmitted(attempt.id); }).catch(() => {});
    return () => control.abort();
  }, [attempt.id, endpoint, expired, onSubmitted]);

  useEffect(() => {
    const control = new AbortController();
    lifecycle.current = control;
    const current = createIntegrityMonitor({
      doc: document, window, inScope: inExamContent,
      onViolation: event => incidentHandler.current(event),
      onBlocked: () => {
        if (content.current) content.current.hidden = true;
        setPhase("blocked");
        exitExamFullscreen();
      },
    });
    monitor.current = current;
    lastContact.current = performance.now();
    if (initial.contact) contactTiming.current = { contact: initial.contact, received: performance.now() };
    if (initial.state === "in_progress" && current.arm()) setPhase("active");
    else {
      setPhase("blocked");
      exitExamFullscreen();
    }
    return () => {
      current.cleanup();
      control.abort();
      // Strict Mode reinitializes the effect synchronously. Only actual cleanup exits fullscreen.
      queueMicrotask(() => { if (monitor.current === current) exitExamFullscreen(); });
    };
  }, [initial.state, initial.contact]);

  useEffect(() => {
    if (open) return;
    monitor.current?.terminate();
    exitExamFullscreen();
  }, [open]);

  function finish(receipt: ExamReceipt) {
    monitor.current?.finalize();
    setPhase("finalized");
    exitExamFullscreen();
    onSubmitted(receipt.attemptId);
  }

  async function report(event: IntegrityEvent) {
    if (content.current) content.current.hidden = true;
    setConfirming(false);
    setError("");
    setPhase("terminating");
    setPendingKind("integrity");
    setRetryingIncident(true);
    const signal = lifecycle.current?.signal;
    if (!signal) return;
    const payload: IntegrityIncident = {
      writerKey: writer, leaseEpoch: attempt.leaseEpoch, clientEventId: crypto.randomUUID(), event,
      clientReportedAt: new Date().toISOString(),
      finalAnswer: draft && question ? { questionId: question.id, expectedRevision: queue.revision, answer: draft } : undefined,
    };
    exitExamFullscreen();
    const receipt = await deliverExamIncident({
      signal,
      report: () => withRequestTimeout(signal, requestSignal => examFetch<{ receipt: ExamReceipt }>(
        `${endpoint}/incidents`, { ...examPayload(payload), signal: requestSignal },
      ).then(result => result.receipt)),
      recover: () => withRequestTimeout(signal, requestSignal => examFetch<{ status: { receipt: ExamReceipt } }>(
        `${endpoint}/result/status`, { signal: requestSignal },
      ).then(result => result.status.receipt)),
      wait: milliseconds => new Promise(resolve => window.setTimeout(resolve, milliseconds)),
      isPermanent: error => error instanceof ExamRequestError &&
        ["EXAM_INVALID_INPUT", "EXAM_NOT_FOUND", "EXAM_WRITER_CHANGED", "UNAUTHORIZED", "FORBIDDEN_ROLE"].includes(error.code ?? ""),
    });
    if (signal.aborted) return;
    setRetryingIncident(false);
    if (receipt) finish(receipt);
  }

  useLayoutEffect(() => { incidentHandler.current = event => { void report(event); }; });

  function acknowledge(next?: ExamContact) {
    const now = performance.now();
    if (next && contactTiming.current && Date.parse(next.serverNow) < Date.parse(contactTiming.current.contact.serverNow)) return;
    if (next) {
      contactTiming.current = { contact: next, received: now };
      setContact(next);
    }
    lastContact.current = now;
    failures.current = 0;
    disconnected.current = next?.state === "interrupted";
    setConnected(!disconnected.current);
  }

  function interrupt() {
    if (monitor.current?.phase !== "active") return;
    disconnected.current = true;
    setConnected(false);
    if (content.current) content.current.hidden = true;
    failures.current += 1;
    nextRetry.current = performance.now() + Math.min(1_000 * 2 ** (failures.current - 1), 5_000) + Math.random() * 400;
  }

  function save(): Promise<boolean> {
    if (saveJob.current) return saveJob.current;
    if (monitor.current?.phase !== "active" || disconnected.current) return Promise.resolve(false);
    if (!queue.dirty.size) return Promise.resolve(true);
    setSaving(true);
    let complete = true;
    const work = queue.flush(async (questionId, answer, expectedRevision) => {
      const signal = lifecycle.current?.signal;
      if (!signal || monitor.current?.phase !== "active" || disconnected.current) { complete = false; return; }
      const send = (revision: number) => withRequestTimeout(signal, requestSignal =>
        examFetch<{ revision: number; savedAt: string; contact?: ExamContact }>(endpoint, {
          ...examPayload({ writerKey: writer, leaseEpoch: attempt.leaseEpoch, questionId, expectedRevision: revision, answer }, "PATCH"),
          signal: requestSignal,
        }));
      let result;
      try { result = await send(expectedRevision); }
      catch (error) {
        // This revision comes from the same authenticated writer and locked attempt as the rejected save.
        if (!(error instanceof ExamRequestError) || error.code !== "EXAM_ANSWER_STALE" ||
            error.currentRevision === undefined || !Number.isSafeInteger(error.currentRevision) || error.currentRevision <= expectedRevision ||
            monitor.current?.phase !== "active" || disconnected.current) throw error;
        queue.revision = error.currentRevision;
        result = await send(error.currentRevision);
      }
      acknowledge(result.contact);
      setLastSaved(result.savedAt);
      return result.revision;
    }).then(() => complete).catch(err => {
      interrupt();
      if (err instanceof ExamRequestError && err.code === "EXAM_ATTEMPT_CLOSED") setRemaining(0);
      return false;
    }).finally(() => {
      redraw(value => value + 1);
      setSaving(false);
      saveJob.current = null;
    });
    saveJob.current = work;
    return work;
  }

  function edit(answer: ExamAnswer) {
    if (!question || submitting.current || disconnected.current || monitor.current?.phase !== "active") return;
    queue.edit(question.id, answer);
    redraw(value => value + 1);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void save(); }, answer.kind === "option" ? 180 : 650);
  }

  async function heartbeat(force = false) {
    if (monitor.current?.phase !== "active" || heartbeatBusy.current) return;
    if (!force && (contactTiming.current?.contact.state === "interrupted" ||
        (disconnected.current ? failures.current >= 4 || performance.now() < nextRetry.current
          : performance.now() - lastContact.current < EXAM_CONTACT_MS))) return;
    const signal = lifecycle.current?.signal;
    if (!signal) return;
    heartbeatBusy.current = true;
    try {
      const { contact: current } = await withRequestTimeout(signal, requestSignal => examFetch<{ contact: ExamContact }>(
        `${endpoint}/heartbeat`, { ...examPayload({ writerKey: writer, leaseEpoch: attempt.leaseEpoch }), signal: requestSignal },
      ));
      if (monitor.current?.phase !== "active") return;
      acknowledge(current);
      if (current.state === "in_progress") void save();
    } catch (err) {
      interrupt();
      if (err instanceof ExamRequestError && err.code === "EXAM_ATTEMPT_CLOSED") setRemaining(0);
    } finally { heartbeatBusy.current = false; }
  }

  useLayoutEffect(() => {
    heartbeatHandler.current = () => {
      void heartbeat();
      if (monitor.current?.phase === "active" && !disconnected.current && queue.dirty.size &&
        performance.now() - lastContact.current > 4_000) void save();
    };
  });
  useEffect(() => {
    const offline = () => interrupt();
    const online = () => { failures.current = 0; nextRetry.current = 0; heartbeatHandler.current(); };
    const timer = window.setInterval(() => heartbeatHandler.current(), 1_000);
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(saveTimer.current);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, []);


  async function submit(savedOnly = false) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    if (!savedOnly && (!await save() || queue.dirty.size || !monitor.current?.terminate())) {
      submitting.current = false;
      setBusy(false);
      return;
    }
    setPhase("terminating");
    setPendingKind("normal");
    setConfirming(false);
    setBusy(true);
    setError("");
    try {
      const { receipt } = await examFetch<{ receipt: ExamReceipt }>(`${endpoint}/submit`, examPayload({
        writerKey: writer, leaseEpoch: attempt.leaseEpoch,
      }));
      finish(receipt);
    } catch (err) {
      // A request may have committed even if its response was lost.
      try {
        const { status } = await examFetch<{ status: { receipt: ExamReceipt } }>(`${endpoint}/result/status`);
        finish(status.receipt);
        return;
      } catch {
        setError(err instanceof Error ? err.message : "Your submission could not be confirmed. Try again.");
      }
      exitExamFullscreen();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const isAnswered = (answer?: ExamAnswer) => answer?.kind === "option" || (answer?.kind === "text" && Boolean(answer.text.trim()));
  const finalCount = answered + [...queue.dirty.entries()].reduce((total, [id, answer]) =>
    total + (attachments.includes(id) ? 0 : Number(isAnswered(answer)) - Number(isAnswered(queue.saved.get(id)))), 0);


  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <Card className="space-y-4 p-4 sm:p-6">
      <h2 className="break-words text-xl font-semibold">{attempt.title}</h2>
      {attempt.instructions && <p className="whitespace-pre-wrap break-words text-sm">{attempt.instructions}</p>}
      {active ? (
        <div key="active-exam" ref={content} data-exam-content className="space-y-4 print:hidden">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span role="timer" aria-label="Time remaining">Time remaining: <strong>{clock}</strong></span>
            <span>{answered} of {attempt.questions.length} answers saved</span>
            <span>Integrity monitoring active · Fullscreen confirmed</span>
          </div>
          {question && (
            <div className="space-y-3">
              <p className="text-sm">Question {questionIndex + 1} of {attempt.questions.length} · {question.maxMarks} marks</p>
              <p className="whitespace-pre-wrap break-words text-base font-medium">{question.text}</p>
              {question.options.length ? (
                <fieldset className="space-y-2" disabled={!canEdit}>
                  <legend className="sr-only">Choose one answer</legend>
                  {question.options.map(option => (
                    <label key={option.id} className="flex min-h-11 items-center gap-2 rounded-lg border p-2 dark:border-slate-700">
                      <input type="radio" name="exam-answer" checked={choice.kind === "option" && choice.optionId === option.id}
                        onChange={() => edit({ kind: "option", optionId: option.id })} />
                      <span className="min-w-0 break-words">{option.text}</span>
                    </label>
                  ))}
                </fieldset>
              ) : (
                <label className="block text-sm">Your answer
                  <textarea disabled={!canEdit} rows={5} maxLength={12_000} value={choice.kind === "text" ? choice.text : ""}
                    onChange={event => edit({ kind: "text", text: event.target.value })}
                    className="mt-1 block w-full rounded-lg border bg-transparent p-3 dark:border-slate-700" />
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={!canEdit || !queue.dirty.size || saving} onClick={() => void save()}>Save answer</Button>
                <Button type="button" variant="outline" disabled={!canEdit || choice.kind === "blank"}
                  onClick={() => edit(blank)}>Clear answer</Button>

              </div>
              {attachments.includes(question.id) && <p className="text-sm">A previously saved image is retained with this answer.</p>}
            </div>
          )}
          <nav aria-label="Exam questions" className="flex flex-wrap gap-2">
            {attempt.questions.map((item, index) => (
              <Button key={item.id} type="button" size="sm" variant={index === questionIndex ? "primary" : "outline"}
                aria-current={index === questionIndex ? "step" : undefined} disabled={busy}
                onClick={() => { void save(); setQuestionIndex(index); setError(""); }}>
                {index + 1}
              </Button>
            ))}
          </nav>
          <p role="status" className="text-sm">{saving ? "Saving…" : queue.dirty.size ? "Unsaved changes" : "All answers saved"}
            {lastSaved && ` · Last saved at ${new Date(lastSaved).toLocaleTimeString()}`}</p>
          <Button type="button" disabled={!canEdit} onClick={() => setConfirming(true)}>Review &amp; Submit</Button>
        </div>
      ) : pendingKind === "integrity" ? (
        <div key="pending-integrity" role="status" className="space-y-2">
          <h3 className="font-semibold">Automatic submission pending</h3>
          <p>Examination interaction is locked. {retryingIncident
            ? "Waiting for server confirmation."
            : "The server has not confirmed submission. Reconnect and check the Dashboard for a receipt."}</p>
          <p>Contact your teacher if this was accidental or caused by a technical interruption.</p>
        </div>
      ) : pendingKind === "normal" ? (
        <div key="pending-normal" className="space-y-2">
          <p role="status">{busy ? "Submitting examination…" : "Submission has not been confirmed."}</p>
          {!busy && phase !== "finalized" && <Button type="button" onClick={() => void submit(true)}>Retry with saved answers</Button>}
        </div>
      ) : open && !connected ? (
        <div key="connection-interrupted" className="space-y-2" role="status">
          <h3 className="font-semibold">Connection interrupted</h3>
          <p>Examination content is locked. Unsaved edits remain in this tab while it stays open.</p>
          <p>Time remaining: {clock}{recoverySeconds !== null && ` · Recovery cutoff in ${recoverySeconds}s`}</p>
          {contact?.state === "interrupted" && recoverySeconds !== 0
            ? <Button type="button" onClick={() => { if (monitor.current?.terminate()) onRecover(attempt.id); }}>Continue to recovery</Button>
            : <Button type="button" onClick={() => void heartbeat(true)}>Check connection</Button>}
        </div>
      ) : open ? (
        <p role="status">{phase === "initializing" ? "Starting integrity monitoring…" :
          "Attempt continuation unavailable. Saved answers and the original server deadline are unchanged."}</p>
      ) : (
        <p role="status">{attempt.state === "finalized" ? "This attempt is closed." :
          attempt.state === "interrupted" ? "This attempt is interrupted." : "Time expired. The attempt no longer accepts answers."}</p>
      )}
      {busy && <p role="status" className="text-sm">Working…</p>}
      {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
      {confirming && active && (
        <Modal aria-labelledby="assigned-submit-title" onClose={() => { if (!busy) setConfirming(false); }}>
          <div data-exam-content className="print:hidden"><Card className="space-y-4 p-5">
            <h3 id="assigned-submit-title" className="text-lg font-semibold">Submit this examination?</h3>
            <p>{finalCount} answered · {attempt.questions.length - finalCount} unanswered</p>
            <p>Submission locks your answers. Results remain unavailable until the exam release conditions are met.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={busy} data-dialog-initial-focus onClick={() => setConfirming(false)}>Continue answering</Button>
              <Button type="button" disabled={busy} onClick={() => void submit()}>{busy ? "Submitting…" : "Confirm & Submit"}</Button>
            </div>
          </Card></div>
        </Modal>
      )}
    </Card>
  );
}
