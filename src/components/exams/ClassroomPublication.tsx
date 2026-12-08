"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Card } from "@/components/ui/Primitives";
import { paperSnapshot, type PublishedAssignment } from "@/lib/exams/publication";
import type { Assessment } from "@/lib/schemas";

const endpoint = "/api/exams/assignments";
const fieldClass = "mt-1 w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 dark:border-slate-700";
type PublicationData = {
  assignments: PublishedAssignment[];
  classrooms: { id: string; name: string }[];
  serverNow: string;
};

function usePublicationData() {
  const [data, setData] = useState<PublicationData | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (res.ok) {
          const payload = await res.json() as PublicationData;
          if (!controller.signal.aborted) setData(payload);
        }
      } catch {
        // Publishing is absent from ordinary educator workflows when unavailable.
      }
    })();
    return () => controller.abort();
  }, []);
  return data;
}

export function AssignToClassroom({ paper }: { paper: Assessment }) {
  const data = usePublicationData();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastRequest = useRef<{ signature: string; key: string } | null>(null);

  if (!data || !paper.educatorApproved) return null;

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const available = new Date(String(fields.get("availableAt")));
    const closes = new Date(String(fields.get("closesAt")));
    setMessage(null);
    setError(null);
    setBusy(true);
    try {
      if (!fields.getAll("classroomIds").length) throw new Error("Select at least one classroom.");
      if (!Number.isFinite(+available) || !Number.isFinite(+closes)) throw new Error("Enter a valid availability and closing time.");
      const bytes = new TextEncoder().encode(JSON.stringify(paperSnapshot(paper)));
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const paperRevision = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const body = {
        paperId: paper.id,
        paperRevision,
        classroomIds: fields.getAll("classroomIds"),
        title: fields.get("title"),
        description: fields.get("description"),
        instructions: fields.get("instructions"),
        availableAt: available.toISOString(),
        closesAt: closes.toISOString(),
        durationMinutes: Number(fields.get("durationMinutes")),
        maxAttempts: Number(fields.get("maxAttempts")),
      };
      const signature = JSON.stringify(body);
      if (lastRequest.current?.signature !== signature) {
        lastRequest.current = { signature, key: crypto.randomUUID() };
      }
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, publicationKey: lastRequest.current.key }),
      });
      const result = await res.json() as { assignment?: PublishedAssignment; error?: string };
      if (!res.ok || !result.assignment) throw new Error(result.error || "Could not publish this assignment.");
      setMessage(`Published “${result.assignment.title}” to ${result.assignment.classroomIds.length} classroom(s).`);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not publish this assignment.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="no-print">
      <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        Assign to Classroom
      </Button>
      {message && <p role="status" className="mt-2 text-sm">{message}</p>}
      {open && (
        <Card className="mt-3 p-4">
          <h2 className="text-base font-semibold">Publish classroom assignment</h2>
          {data.classrooms.length === 0 ? (
            <p className="mt-2 text-sm">Create a classroom in Classrooms &amp; Students first.</p>
          ) : (
            <form className="mt-3 space-y-3 text-sm" onSubmit={publish}>
              <p>Students select objective answers and type written responses. Monitored exams do not accept camera or image uploads.</p>
              <label className="block">Assignment title
                <input name="title" defaultValue={paper.title} maxLength={160} required className={fieldClass} />
              </label>
              <fieldset>
                <legend>Classrooms</legend>
                <div className="mt-1 max-h-44 space-y-2 overflow-y-auto">
                  {data.classrooms.map(room => (
                    <label key={room.id} className="flex items-start gap-2 break-words">
                      <input type="checkbox" name="classroomIds" value={room.id} className="mt-1" />{room.name}
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="block">Description <span className="text-slate-500">(optional)</span>
                <textarea name="description" maxLength={1000} className={fieldClass} />
              </label>
              <label className="block">Instructions <span className="text-slate-500">(optional)</span>
                <textarea name="instructions" maxLength={4000} className={fieldClass} />
              </label>
              <p>Dates use this device&apos;s time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label>Available from<input name="availableAt" type="datetime-local" required className={fieldClass} /></label>
                <label>Closes at<input name="closesAt" type="datetime-local" required className={fieldClass} /></label>
                <label>Duration (minutes)
                  <input name="durationMinutes" type="number" min={1} max={240} defaultValue={paper.durationMinutes} required className={fieldClass} />
                </label>
                <label>Maximum attempts<input name="maxAttempts" type="number" min={1} max={5} defaultValue={1} required className={fieldClass} /></label>
              </div>
              <label className="flex items-start gap-2">
                <input type="checkbox" required className="mt-1" />
                <span>I confirm the classrooms and schedule. Publishing freezes this paper version for the assignment.</span>
              </label>
              {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
              <Button type="submit" size="sm" disabled={busy}>{busy ? "Publishing…" : "Publish assignment"}</Button>
            </form>
          )}
        </Card>
      )}
    </div>
  );
}
