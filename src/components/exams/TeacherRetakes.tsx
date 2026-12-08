"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button, Card } from "@/components/ui/Primitives";
import { EXAM_RETAKE_CUMULATIVE_LIMIT, type ExamRetake } from "@/lib/exams/recovery-contracts";

type RetakeDetails = {
  participants: { id: string; name: string; classroom: string; grants: ExamRetake[];
    score: { awarded: number; possible: number } | null }[];
  canGrant: boolean;
  nextCursor?: string | null;
  cap: string;
};

export function TeacherRetakes({ assignmentId, initialParticipantId, onChange }: { assignmentId: string; initialParticipantId?: string; onChange?: () => void }) {
  const endpoint = `/api/exams/assignments/${assignmentId}/retakes`;
  const [details, setDetails] = useState<RetakeDetails | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState(initialParticipantId ?? "");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const request = useRef({ key: "", signature: "" });
  const student = details?.participants.find(item => item.id === selected);
  const field = "mt-1 block w-full rounded-md border bg-transparent p-2 dark:border-slate-700";

  async function load(trail = cursors) {
    const result = await fetch(initialParticipantId ? `${endpoint}?participant=${encodeURIComponent(initialParticipantId)}` : trail.length ? `${endpoint}?after=${trail.at(-1)}` : trail.length ? `${endpoint}?after=${trail.at(-1)}` : endpoint, { cache: "no-store" });
    const data = await result.json();
    if (!result.ok) throw new Error(data.error || "Retake options are unavailable.");
    setDetails(data as RetakeDetails);
    setCursors(trail);
  }

  async function toggle() {
    setOpen(!open);
    setError("");
    if (open) return;
    setBusy(true);
    try { await load(); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not load retake options."); }
    finally { setBusy(false); }
  }

  async function move(trail: string[]) {
    setBusy(true);
    setError("");
    setSelected("");
    try { await load(trail); }
    catch { setError("Could not load this retake page."); }
    finally { setBusy(false); }
  }

  async function send(body: object, success: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(endpoint, { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Retake action failed.");
      request.current = { key: "", signature: "" };
      setNotice(success);
      await load();
      onChange?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Retake action failed.");
    } finally { setBusy(false); }
  }

  function grant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!student || !details?.canGrant || busy) return;
    const data = new FormData(event.currentTarget);
    const deadline = String(data.get("deadline") ?? "");
    const closes = deadline ? new Date(deadline) : null;
    if (closes && (!Number.isFinite(+closes) || +closes > Date.parse(details.cap))) {
      setError("Choose a deadline within the authorization cap.");
      return;
    }
    const payload = {
      action: "grant", assignmentId, participationId: student.id, extraAttempts: Number(data.get("attempts")),
      reason: String(data.get("reason") ?? ""), remarks: String(data.get("remarks") ?? ""),
      expiresAt: closes?.toISOString(),
    };
    const signature = JSON.stringify(payload);
    if (signature !== request.current.signature) {
      request.current = { signature, key: crypto.randomUUID() };
    }
    void send({ ...payload, requestKey: request.current.key }, "Retake granted.");
  }

  return (
    <div className="mt-2">
      <Button type="button" variant="outline" size="sm" aria-expanded={open} disabled={busy} onClick={() => void toggle()}>
        {open ? "Hide retakes" : "Manage retakes"}
      </Button>
      {open && (
        <Card className="mt-2 space-y-3 p-3">
          <h3 className="font-semibold">Individual retake permissions</h3>
          {details?.participants.length === 0 && <p>No eligible consenting participants.</p>}
          {details && details.participants.length > 0 && (
            <label className="block">Eligible student
              <select className={field} value={selected} onChange={event => setSelected(event.target.value)}>
                <option value="">Select a student</option>
                {details.participants.map(item => <option key={item.id} value={item.id}>{item.name} · {item.classroom}</option>)}
              </select>
            </label>
          )}
          {!initialParticipantId && details && <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy || !cursors.length}
              onClick={() => void move(cursors.slice(0, -1))}>Previous eligible students</Button>
            <Button type="button" variant="outline" size="sm" disabled={busy || !details.nextCursor}
              onClick={() => { if (details.nextCursor) void move([...cursors, details.nextCursor]); }}>Next eligible students</Button>
          </div>}
          {student?.score && <p>Latest graded attempt: {student.score.awarded} / {student.score.possible}</p>}
          {student?.grants.map(item => (
            <div key={item.id} className="space-y-1">
              <p>{item.remaining} unused · expires {new Date(item.expiresAt).toLocaleString()}</p>
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() =>
                void send({ action: "revoke", assignmentId, grantId: item.id }, "Unused retake revoked.")}>Revoke unused grant</Button>
            </div>
          ))}
          {student && details?.canGrant && (
            <form key={student.id} className="space-y-2" onSubmit={grant}>
              <label className="block">Additional attempts<input className={field} name="attempts" type="number" min="1" max={EXAM_RETAKE_CUMULATIVE_LIMIT} defaultValue="1" required /></label>
              <label className="block">Reason<textarea className={field} name="reason" maxLength={500} required /></label>
              <label className="block">Remarks for the student<textarea className={field} name="remarks" maxLength={1000} /></label>
              <label className="block">Custom deadline<input className={field} name="deadline" type="datetime-local" /></label>
              <p>The default deadline is two hours from grant creation, limited by the authorization cap of {new Date(details.cap).toLocaleString()}.</p>
              <p>Granting a retake can delay results for other students using this paper.</p>
              <Button type="submit" size="sm" disabled={busy || student.grants.length > 0}>Grant Retake</Button>
            </form>
          )}
          {details && !details.canGrant && <p>This paper is outside its retake window or sealed. Use a different secure paper for a new sitting.</p>}
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert">{error}</p>}
        </Card>
      )}
    </div>
  );
}
