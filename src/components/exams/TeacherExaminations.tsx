"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button, Card } from "@/components/ui/Primitives";
import { Modal } from "@/components/ui/Modal";
import { McqResultAnswers } from "@/components/assessment/McqResultAnswers";
import { TeacherGradingRetry } from "./TeacherGradingRetry";
import { TeacherRetakes } from "./TeacherRetakes";
import { requestExamWork } from "./exam-work-client";
import { participationLabels, incidentReviewLabels, examConfidentialityNotice, gradingLabels } from "@/lib/exams/teacher-contracts";
import type { teacherAssignments, teacherExamOverview, teacherSubmissions } from "@/lib/exams/teacher-dashboard-store";
import type { teacherExamAttempt } from "@/lib/exams/teacher-attempt-store";

type List = Awaited<ReturnType<typeof teacherAssignments>>;
type Overview = Awaited<ReturnType<typeof teacherExamOverview>>;
type Submissions = Awaited<ReturnType<typeof teacherSubmissions>>;
type Attempt = Awaited<ReturnType<typeof teacherExamAttempt>>;
type Action = "close" | "cancel" | "archive";
const endpoint = "/api/exams/teacher";
const field = "mt-1 w-full rounded-md border border-slate-300 bg-white p-2 text-sm dark:border-slate-700 dark:bg-slate-900";
const labels: Record<string, string> = {
  fullscreen_exit: "Fullscreen exit", hidden: "Document became hidden", visibility_hidden: "Document became hidden",
  visibility_change: "Document visibility changed", clipboard: "Restricted clipboard action",
  copy: "Restricted copy", cut: "Restricted cut", paste: "Restricted paste",
  clipboard_copy: "Restricted copy", clipboard_cut: "Restricted cut", clipboard_paste: "Restricted paste",
  normal: "Normal submission", integrity: "Integrity auto-submission", deadline: "Deadline expired",
  interruption: "Technical interruption", assignment_closed: "Assignment deadline expired",
};
const label = (value: string | null) => value ? labels[value] ?? value.replaceAll("_", " ") : "—";
const date = (value: string | null) => value ? new Date(value).toLocaleString() : "—";
const mark = (value: number | null) => value ?? "Suppressed";

function useRead<T>(url: string, revision = 0, keepWhileRefreshing = false) {
  const [data, setData] = useState<{ url: string; revision: number; value: T }>();
  const [error, setError] = useState<{ url: string; revision: number; message: string; status: number }>();
  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      try {
        const response = await fetch(url, { cache: "no-store", signal: abort.signal });
        const payload = await response.json();
        if (abort.signal.aborted) return;
        if (!response.ok) setError({ url, revision, message: payload.error ?? "Could not load this view.", status: response.status });
        else setData({ url, revision, value: payload as T });
      } catch {
        if (!abort.signal.aborted) setError({ url, revision, message: "Could not load this view.", status: 0 });
      }
    })();
    return () => abort.abort();
  }, [url, revision]);
  return {
    data: data?.url === url && (keepWhileRefreshing || data.revision === revision) ? data.value : undefined,
    error: error?.url === url && error.revision === revision ? error : undefined,
  };
}

async function post(url: string, body: object) {
  const response = await fetch(url, {
    method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.json()).error ?? "Could not save this action.");
}

function Search({ items, submissions = false, apply }: {
  items: { id: string; name: string }[]; submissions?: boolean; apply: (query: string) => void;
}) {
  const entries = submissions ? Object.entries(participationLabels) :
    ["upcoming", "available", "closed", "cancelled", "archived"].map(item => [item, item]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) if (typeof value === "string" && value.trim()) data.set(key, value.trim());
    apply(data.toString());
  }
  return <form onSubmit={submit} className="grid items-end gap-2 sm:grid-cols-2 xl:grid-cols-5">
    <label>{submissions ? "Student name" : "Assignment or question paper"}<input name="q" className={field} maxLength={100} /></label>
    <label>Classroom<select name="classroom" className={field}><option value="">All classrooms</option>
      {items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Status<select name="status" className={field}><option value="">All statuses</option>
      {entries.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
    {submissions && <label>Sort by<select name="sort" className={field}><option value="name">Student name</option>
      <option value="recent">Most recent attempt</option><option value="score">Latest eligible score</option></select></label>}
    <Button type="submit">Apply filters</Button>
  </form>;
}

export function ExamPagination({ page, hasMore, select }: { page: number; hasMore: boolean; select: (page: number) => void }) {
  return <div className="flex flex-wrap items-center gap-2">
    <Button type="button" variant="outline" size="sm" disabled={page === 1} onClick={() => select(page - 1)}>Previous</Button>
    <span>Page {page}</span>
    <Button type="button" variant="outline" size="sm" disabled={!hasMore} onClick={() => select(page + 1)}>Next</Button>
  </div>;
}

export function TeacherExaminations({ classrooms }: { classrooms: { id: string; name: string }[] }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string>();
  const { data, error } = useRead<List>(`${endpoint}?page=${page}&${query}`, revision);
  if (error?.status === 404) return null;
  return <Card className="space-y-4 p-4 sm:p-6">
    <h2 className="text-lg font-bold">Examinations</h2>
    <p>Published teacher assignments. Participation and grading statistics include only students with current consent.</p>
    <Search items={classrooms} apply={value => { setQuery(value); setPage(1); setSelected(undefined); setRevision(v => v + 1); }} />
    {error ? <p role="alert">{error.message}</p> : !data ? <p role="status">Loading examinations…</p> :
      <>
        {!data.assignments.length && <p>No assignments match these filters.</p>}
        <div className="grid gap-3 xl:grid-cols-2">{data.assignments.map(item =>
          <div key={item.id} className="min-w-0 space-y-2 rounded-lg border p-3 dark:border-slate-700">
            <h3 className="break-words font-semibold">{item.title}</h3>
            <p className="break-words">{item.sourcePaper} · {item.classrooms.map(room => room.name).join(", ")}</p>
            <p className="capitalize">{item.status} · {item.durationMinutes} min · {item.maximumMarks} marks</p>
            <p>Published {date(item.publishedAt)} · Opens {date(item.availableAt)} · Closes {date(item.closesAt)}</p>
            {item.summary && <p>{item.summary.participants} consent-authorized · {item.summary.submitted} submitted at least once · {item.summary.latestFinalized} latest attempts finalized · {item.summary.active} active attempts · {item.summary.graded} students with grades · {item.summary.pending} grading pending · {item.summary.review} need review · {item.summary.released} results released · {item.summary.awaitingRelease} awaiting release · {item.summary.outstandingGrants} retake starts available</p>}
            <Button type="button" variant="outline" aria-pressed={selected === item.id}
              onClick={() => setSelected(selected === item.id ? undefined : item.id)}>{selected === item.id ? "Hide assignment" : "View assignment"}</Button>
          </div>)}</div>
        <ExamPagination page={page} hasMore={data.hasMore} select={value => { setPage(value); setSelected(undefined); }} />
      </>}
    {selected && <AssignmentDetail key={selected} id={selected} changed={() => setRevision(v => v + 1)} />}
  </Card>;
}

const actionText = {
  close: "New starts will stop and unused retake grants will be revoked. Active attempts can finish by their recorded deadlines. The published result embargo remains in effect.",
  cancel: "This stops all future starts. Cancellation is allowed only if no attempt has started.",
  archive: "The assignment moves to archived status. Eligible history, receipts and evidence remain available.",
};

function AssignmentDetail({ id, changed }: { id: string; changed: () => void }) {
  const [revision, refresh] = useState(0);
  const [action, setAction] = useState<{ kind: Action; requestKey: string }>();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [exportPage, setExportPage] = useState(1);
  const [exportStatus, setExportStatus] = useState("");
  const [continuation, setContinuation] = useState<string>();
  const url = `${endpoint}/${id}`;
  const { data, error } = useRead<Overview>(url, revision, true);
  const [processing, setProcessing] = useState<"available" | "retry">();
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      let wait = 25_000;
      if (!document.hidden) {
        try {
          const response = await requestExamWork({ assignmentId: id }, controller.signal);
          if (controller.signal.aborted || [401, 403, 404].includes(response.status)) return;
          if (response.ok) {
            setProcessing("available");
            refresh(value => value + 1);
          } else {
            setProcessing("retry");
            const retryAfter = Number(response.headers.get("Retry-After"));
            wait = Math.max(60_000, Number.isFinite(retryAfter) ? retryAfter * 1_000 : 0);
          }
        } catch {
          if (controller.signal.aborted) return;
          setProcessing("retry");
          wait = 60_000;
        }
      }
      timer = window.setTimeout(poll, wait);
    }
    void poll();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [id]);
  async function downloadCsv(href: string, kind: string) {
    setExportStatus("Preparing CSV page…");
    setContinuation(undefined);
    try {
      const response = await fetch(href, { cache: "no-store" });
      if (!response.ok) throw new Error((await response.json()).error ?? "CSV export unavailable.");
      const blobUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = `exam-${kind}.csv`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1_000);
      const nextCursor = response.headers.get("x-next-cursor");
      const nextPage = response.headers.get("x-next-page");
      setContinuation(nextCursor ? `${url}?view=${kind}&after=${encodeURIComponent(nextCursor)}` :
        nextPage ? `${url}?view=${kind}&page=${nextPage}` : undefined);
      setExportStatus(response.headers.has("x-results-truncated") && !nextCursor ? "Export page limit reached. Apply a classroom filter through the API to continue." :
        nextCursor || nextPage ? "CSV downloaded. More records are available." : "CSV page downloaded.");
    } catch (error) { setExportStatus(error instanceof Error ? error.message : "CSV export failed."); }
  }

  async function confirm() {
    if (!action) return;
    setBusy(true);
    setFailure("");
    try {
      await post(url, { action: action.kind, requestKey: action.requestKey, confirmed: true });
      setAction(undefined);
      refresh(v => v + 1);
      changed();
    } catch (err) { setFailure(err instanceof Error ? err.message : "Could not change this assignment."); }
    finally { setBusy(false); }
  }
  if (error) return <p role="alert">{error.message}</p>;
  if (!data) return <p role="status">Loading assignment…</p>;
  const { assignment, metrics, suppression } = data;
  const actions: Action[] = assignment.state === "published" ? ["close", "cancel"] :
    assignment.state === "closed" || assignment.state === "cancelled" ? ["archive"] : [];
  return <section aria-label="Assignment details" className="min-w-0 space-y-4 border-t border-slate-300 pt-4 dark:border-slate-700">
    <h3 className="break-words text-lg font-bold">{assignment.title} overview</h3>
    <p className="capitalize">Assignment status: {assignment.status}</p>
    {processing && <p role="status">{processing === "retry"
      ? "Exam processing is temporarily unavailable. This view will retry."
      : "Keep this assignment open to process and refresh pending examinations."}</p>}
    <div className="flex flex-wrap gap-2">{actions.map(kind =>
      <Button type="button" variant="outline" key={kind} onClick={() => {
        setFailure(""); setAction({ kind, requestKey: crypto.randomUUID() });
      }}>{kind.charAt(0).toUpperCase() + kind.slice(1)} assignment</Button>)}</div>
    {action && <Modal aria-labelledby="exam-lifecycle-heading" onClose={() => { if (!busy) setAction(undefined); }}>
      <h3 id="exam-lifecycle-heading" className="font-bold capitalize">{action.kind} assignment?</h3>
      <p className="my-3">{actionText[action.kind]}</p>
      {failure && <p role="alert">{failure}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" data-dialog-initial-focus disabled={busy} onClick={() => setAction(undefined)}>Go back</Button>
        <Button type="button" disabled={busy} onClick={() => void confirm()}>Confirm {action.kind}</Button>
      </div>
    </Modal>}
    {data.actions.length > 0 && <details><summary>Assignment activity</summary><ul>
      {data.actions.map((entry, index) => <li key={index}>{label(entry.action)} · {date(entry.at)}</li>)}</ul></details>}
    <section aria-label="Consent-authorized analytics" className="space-y-2">
      <h4 className="font-bold">Consent-authorized analytics</h4>
      {metrics ? <>
        <p>Of {metrics.participants} authorized participants, {metrics.participationRate}% have started and {metrics.completionRate}% have submitted at least one eligible attempt. Participation status uses each student’s latest eligible attempt.</p>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {Object.entries(metrics.counts).map(([status, count]) => <div key={status}><dt>{participationLabels[status as keyof typeof participationLabels]}</dt><dd className="font-bold">{count}</dd></div>)}
        </dl>
        <p>{metrics.completion?.submitted} submitted at least once · {metrics.completion?.latestFinalized} latest attempts finalized · {metrics.completion?.active} active attempts · {metrics.completion?.graded} students with grades</p>
        <p>{metrics.progress.pending} grading pending · {metrics.progress.review} need review · {metrics.progress.outstandingGrants} retake starts available · {metrics.progress.released} released · {metrics.progress.awaitingRelease} awaiting release</p>
        <p>Graded attempts: {mark(metrics.gradedAttempts)} · Students with eligible grades: {mark(metrics.scoredStudents)}</p>
        {metrics.scores && <>
          <p>Latest eligible graded attempt per student: average {metrics.scores.average}% · median {metrics.scores.median}% · range {metrics.scores.lowest}–{metrics.scores.highest}%</p>
          <p>Score distribution: {metrics.scores.distribution.map((count, i) => `${i * 20}–${i === 4 ? 100 : i * 20 + 19}%: ${count}`).join(" · ")}</p>
        </>}
        <p>Average normal completion time: {metrics.completionTime ? `${Math.round(metrics.completionTime.seconds)} seconds, from ${metrics.completionTime.samples} students’ latest normal submission` : "Suppressed"}</p>
        <p>Retake attempts: {mark(metrics.retakeAttempts)} · Technical interruptions: {mark(metrics.interruptions)}</p>
        <p>Observed integrity events: {Object.entries(metrics.incidents ?? {}).map(([event, count]) => `${label(event)}: ${count}`).join(" · ") || "Suppressed"}</p>
        {metrics.questions.length > 0 && <details><summary>Question performance by total earned and available marks</summary><ul>
          {metrics.questions.map(q => <li key={q.id}>Question {q.number}: {q.percent === null ? "Suppressed" : `${q.percent}% across ${q.students} students`}</li>)}
        </ul></details>}
        <p className="text-sm">Performance and event metrics require at least five contributing students.</p>
      </> : <p>{suppression === "report-limit" ? "Aggregate reports support up to 500 consenting participants and 3,000 attempts." : "Analytics require at least five consenting participants."}</p>}
    </section>
    <TeacherRetakes assignmentId={id} onChange={changed} />
    <div className="flex flex-wrap items-end gap-3">
      <p className="w-full text-sm">{examConfidentialityNotice} Each download contains one page. Live consent or record changes can affect later pages.</p>
      <label>CSV page (100 rows)<input type="number" className={field} min={1} max={100} value={exportPage}
        onChange={event => setExportPage(Math.min(100, Math.max(1, Number(event.target.value) || 1)))} /></label>
      {["participation", "scores", "incidents"].map(view => {
        const href = `${url}?view=${view}&page=${exportPage}`;
        return <a className="underline" key={view} href={href} onClick={event => {
          event.preventDefault(); void downloadCsv(href, view);
        }}>Download {view} CSV</a>;
      })}
      {continuation && <Button type="button" variant="outline" size="sm" onClick={() => {
        const kind = new URL(continuation, window.location.origin).searchParams.get("view") ?? "participation";
        void downloadCsv(continuation, kind);
      }}>Download next CSV page</Button>}
      {exportStatus && <p className="w-full text-sm" role="status">{exportStatus}</p>}
    </div>
    <SubmissionList url={url} assignmentId={id} classrooms={assignment.classrooms} revision={revision} />
  </section>;
}

function SubmissionList({ url, assignmentId, classrooms, revision }: {
  url: string; assignmentId: string; classrooms: { id: string; name: string }[]; revision: number;
}) {
  const [page, setPage] = useState(1);
  const [cursors, setCursors] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [attempt, setAttempt] = useState<string>();
  const { data, error } = useRead<Submissions>(`${url}?view=submissions&${query}${page > 1 && cursors[page - 2] ? `&after=${cursors[page - 2]}` : ""}`, revision + refresh, true);
  return <section aria-label="Student submissions" className="space-y-3">
    <h4 className="font-bold">Student submissions</h4>
    <p>Only currently authorized submissions appear. Active attempts don’t include student answers.</p>
    <Search items={classrooms} submissions apply={value => { setQuery(value); setPage(1); setCursors([]); setAttempt(undefined); setRefresh(v => v + 1); }} />
    {error ? <p role="alert">{error.message}</p> : !data ? <p role="status">Loading submissions…</p> :
      <>
        {!data.submissions.length && <p>No authorized records match.</p>}
        <div className="grid gap-2 xl:grid-cols-2">{data.submissions.map(item =>
          <article key={item.id} className="min-w-0 space-y-1 rounded-lg border p-3 dark:border-slate-700">
            <h5 className="break-words font-semibold">{item.name} · {item.classroom}</h5>
            <p>{participationLabels[item.status]}{item.attemptNumber !== null && ` · Attempt ${item.attemptNumber}`}</p>
            <p>Started {date(item.startedAt)} · Submitted {date(item.submittedAt)} · {label(item.reason)}</p>
            <p>Saved answers: {item.savedCount ?? "—"} · Grading: {item.grading ? gradingLabels[item.grading] ?? label(item.grading) : "—"} · Student release: {label(item.release)}</p>
            <p>Latest eligible grade: {item.score ? `${item.score.awarded}/${item.score.possible}` : "—"} · {item.retakes} retake starts available{item.integrity && " · Observed integrity event"}</p>
            {item.attemptId && <Button type="button" variant="outline" onClick={() => setAttempt(item.attemptId!)}>View attempt</Button>}
          </article>)}</div>
        <ExamPagination page={page} hasMore={Boolean(data.nextCursor)} select={value => { if (value > page && data.nextCursor) setCursors([...cursors.slice(0, page - 1), data.nextCursor]); setPage(value); setAttempt(undefined); }} />
      </>}
    {attempt && <AttemptDetail key={attempt} assignmentId={assignmentId} attemptId={attempt} select={setAttempt} />}
  </section>;
}

function AttemptDetail({ assignmentId, attemptId, select }: { assignmentId: string; attemptId: string; select: (id: string) => void }) {
  const [page, setPage] = useState(1);
  const [revision, refresh] = useState(0);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const url = `${endpoint}/${assignmentId}/attempts/${attemptId}`;
  const { data, error } = useRead<Attempt>(`${url}?page=${page}`, revision);
  async function review(event: FormEvent<HTMLFormElement>, incidentId: string) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setNotice("");
    try {
      await post(url, { incidentId, requestKey: crypto.randomUUID(), outcome: values.get("outcome"), remarks: values.get("remarks") });
      setNotice("Review recorded.");
      refresh(v => v + 1);
    } catch (err) { setNotice(err instanceof Error ? err.message : "Could not record the review."); }
    finally { setBusy(false); }
  }
  if (error) return <p role="alert">{error.message}</p>;
  if (!data) return <p role="status">Loading attempt…</p>;
  return <section aria-label="Attempt details" className="space-y-4 rounded-lg border p-3 dark:border-slate-700">
    <h5 className="break-words font-bold">{data.name} · Attempt {data.number}</h5>
    <p>{label(data.state)} · {label(data.reason)} · {data.recoveryCount} recoveries{data.retakeGrantId && " · Authorized retake"}</p>
    <p>Started {date(data.startedAt)} · Recorded deadline {date(data.deadlineAt)} · Submitted {date(data.submittedAt)}</p>
    <TeacherRetakes assignmentId={assignmentId} initialParticipantId={data.participationId} />
    {data.gradingReview && <TeacherGradingRetry url={url} grading={data.gradingReview} refresh={() => refresh(v => v + 1)} />}
    <h6 className="font-bold">Attempt history</h6>
    <p>Latest eligible grade: {data.latestScore ? `${data.latestScore.awarded}/${data.latestScore.possible}` : "—"}</p>
    {data.history.map(item => <div key={item.id} className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={item.id === attemptId} onClick={() => select(item.id)}>Attempt {item.attempt_number}</Button>
      <span>{label(item.state)} · Started {date(item.started_at)} · Submitted {date(item.submitted_at)} · {label(item.submission_reason)}
        {item.awarded !== null && ` · ${item.awarded}/${item.possible}`}{item.integrity && " · Observed integrity event"}
        {item.retake && " · Retake"} · {item.recovery_count} recoveries</span>
    </div>)}
    <h6 className="font-bold">Recorded timeline</h6>
    <ol>{data.timeline.map((entry, i) => <li key={i}>{date(entry.at)} · {entry.label}</li>)}</ol>
    {data.interruptions.map(item => <p key={item.interruptedAt}>Technical interruption at {date(item.interruptedAt)} · Recovery cutoff {date(item.recoverBy)}{item.recoveredAt && ` · Recovered ${date(item.recoveredAt)}`}</p>)}
    {data.incidents.length > 0 && <p>Browser events describe observed activity. A visibility change does not establish why the document became hidden.</p>}
    {notice && <p role="status">{notice}</p>}
    {data.incidents.map(item => <div key={item.id} className="space-y-2 rounded-lg border p-3 dark:border-slate-700">
      <h6 className="font-semibold">{label(item.event)}</h6>
      <p>{date(item.recordedAt)} · {item.elapsedSeconds} seconds elapsed · {item.savedAnswers} saved answers · {label(item.action)}</p>
      {item.classification === "client_observation" && <form className="space-y-2" onSubmit={event => void review(event, item.id)}>
        <label>Review outcome<select name="outcome" className={field}>{Object.entries(incidentReviewLabels).map(([value, text]) =>
          <option key={value} value={value}>{text}</option>)}</select></label>
        <label>Private remarks<textarea name="remarks" className={field} maxLength={1000} /></label>
        <Button type="submit" disabled={busy}>Record review</Button>
      </form>}
    </div>)}
    {data.reviews.length > 0 && <><h6 className="font-bold">Review history</h6><ul>{data.reviews.map((item, index) =>
      <li key={index}>{date(item.recordedAt)} · {item.reviewer} · {incidentReviewLabels[item.outcome as keyof typeof incidentReviewLabels]}{item.remarks && ` · ${item.remarks}`}</li>)}</ul></>}
    {data.grants.length > 0 && <><h6 className="font-bold">Retake history</h6><ul>{data.grants.map(grant =>
      <li key={grant.id}>{label(grant.state)} · {grant.remaining} remaining · {grant.consumed} used · {grant.reason} · {date(grant.createdAt)} to {date(grant.expiresAt)}{grant.remarks && ` · ${grant.remarks}`}</li>)}</ul></>}
    <ExamPagination page={page} hasMore={data.hasMore} select={setPage} />
    {data.grade && <section aria-label="Graded answers" className="min-w-0 space-y-3 break-words">
      <h6 className="font-bold">Graded result</h6>
      {!data.grade.releasedAt && <p role="note" className="font-semibold">{examConfidentialityNotice}</p>}
      <p>{data.grade.awarded}/{data.grade.possible} marks · {Math.round(data.grade.awarded * 100 / data.grade.possible)}% · {data.grade.releasedAt ? `Released ${date(data.grade.releasedAt)}` : "Student result still locked"}</p>
      {data.grade.questions.map((question, index) => <article key={question.id} className="space-y-2 rounded-lg border p-3 dark:border-slate-700">
        <h6 className="whitespace-pre-wrap font-semibold">{index + 1}. {question.text}</h6>
        <p>{question.awarded}/{question.possible} marks</p>
        {question.type === "mcq" ? <McqResultAnswers question={question} evaluation={question} /> :
          <><p className="whitespace-pre-wrap">Student answer: {question.studentResponse || "Unanswered"}</p>
            <p className="whitespace-pre-wrap">Expected answer: {question.correctAnswer}</p></>}
        {question.feedback && <p className="whitespace-pre-wrap">{question.feedback}</p>}
        {question.attached && <a className="underline" href={`${url}?attachment=${encodeURIComponent(question.id)}`}>Download handwritten answer</a>}
      </article>)}
    </section>}
  </section>;
}

type Practice = { page: number; hasMore: boolean; results: { id: string; title: string; percentage: number; submittedAt: string }[] };

export function SharedPracticeHistory({ classroomId, enrollmentId }: { classroomId: string; enrollmentId: string }) {
  const [open, setOpen] = useState(false);
  return <div className="mt-3">
    <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {open ? "Hide practice history" : "View shared practice history"}
    </Button>
    {open && <PracticeList url={`/api/classrooms/${encodeURIComponent(classroomId)}/practice-history?enrollment=${encodeURIComponent(enrollmentId)}`} />}
  </div>;
}

function PracticeList({ url }: { url: string }) {
  const [page, setPage] = useState(1);
  const { data, error } = useRead<Practice>(`${url}&page=${page}`);
  if (error) return <p role="alert">{error.message}</p>;
  if (!data) return <p role="status">Loading shared practice history…</p>;
  return <div className="mt-2 space-y-2">
    {data.results.length ? <ul>{data.results.map(item => <li key={item.id} className="break-words">{item.title} · {item.percentage}% · {date(item.submittedAt)}</li>)}</ul> :
      <p>No results shared under current classroom consent.</p>}
    <ExamPagination page={page} hasMore={data.hasMore} select={setPage} />
  </div>;
}
