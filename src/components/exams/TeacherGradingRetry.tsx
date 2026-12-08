"use client";

import { useRef, useState, type FormEvent } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Primitives";
import { gradingLabels, MAX_TEACHER_GRADING_CYCLES, type TeacherGradingState } from "@/lib/exams/teacher-contracts";

export function TeacherGradingRetry({ url, grading, refresh }: {
  url: string; grading: TeacherGradingState; refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const key = useRef<string | undefined>(undefined);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !reason.trim()) return;
    key.current ??= crypto.randomUUID();
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${url}/retry-grading`, {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim(), requestKey: key.current }),
      });
      if (!response.ok) throw new Error((await response.json()).error ?? "Could not queue evaluation.");
      setOpen(false);
      setReason("");
      key.current = undefined;
      setMessage("Retry queued.");
      refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not queue evaluation."); }
    finally { inFlight.current = false; setBusy(false); }
  }

  const status = grading.state === "queued" && grading.remaining !== null && grading.remaining < MAX_TEACHER_GRADING_CYCLES
    ? "Evaluation queued for retry" : gradingLabels[grading.state] ?? "Evaluation status unavailable";
  return <section className="space-y-2 rounded-lg border p-3 dark:border-slate-700" aria-label="Evaluation status">
    <p className="font-semibold">{status}</p>
    {grading.state === "needs_review" && <>
      <p>The evaluation service could not produce a usable grade.</p>
      {grading.remaining === null ? <p>Teacher retry is unavailable.</p> :
        grading.remaining > 0 ? <>
          <p>{grading.remaining} teacher retry {grading.remaining === 1 ? "cycle" : "cycles"} remaining.</p>
          <Button type="button" onClick={() => { setMessage(""); setOpen(true); }}>Retry Evaluation</Button>
        </> : <p>Escalation required. Refer the attempt to an authorized operator.</p>}
    </>}
    {!open && message && <p role="status">{message}</p>}
    {["queued", "running", "retry"].includes(grading.state) &&
      <Button type="button" variant="outline" size="sm" onClick={refresh}>Refresh evaluation status</Button>}
    {open && <Modal onClose={() => { if (!busy) setOpen(false); }} aria-labelledby="confirm-retry-evaluation">
      <form className="space-y-3" onSubmit={event => void submit(event)}>
        <h6 id="confirm-retry-evaluation" className="text-lg font-bold">Confirm evaluation retry</h6>
        <p>This queues another evaluation of the finalized answers. The request and reason will be recorded.</p>
        <label className="block">Retry reason
          <textarea className="mt-1 block w-full rounded border bg-transparent p-2" required maxLength={500}
            value={reason} disabled={busy} onChange={event => { key.current = undefined; setReason(event.target.value); }} />
        </label>
        {message && <p role="alert">{message}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy || !reason.trim()}>Confirm Retry</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      </form>
    </Modal>}
  </section>;
}
