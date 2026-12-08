import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { examClock, examIso, type ExamTime } from "./finalizer";
import type { ExamTransaction } from "./publication-store";
import { ExamStudentError } from "./student-store";
import { ownedTeacherExam } from "./teacher-dashboard-store";
import { type assignmentMutation } from "./teacher-contracts";

export async function changeTeacherAssignment(tx: ExamTransaction, teacherId: string, assignmentId: string,
  input: z.infer<typeof assignmentMutation>) {
  const owned = await ownedTeacherExam(tx, teacherId, assignmentId);
  const { rows: [actor] } = await tx.query(
    "SELECT uid FROM users WHERE uid = $1 AND role = 'teacher' AND email_verified FOR SHARE", [teacherId],
  );
  if (!actor) throw new ExamStudentError("Assignment not found.", 404, "EXAM_NOT_FOUND");
  await tx.query("SELECT id FROM exam_disclosure_groups WHERE id = $1 FOR UPDATE", [owned.group_id]);
  const { rows: [row] } = await tx.query<{ state: string; closed_at: ExamTime | null }>(
    "SELECT state, closed_at FROM classroom_assignments WHERE id = $1 AND teacher_id = $2 FOR UPDATE", [assignmentId, teacherId],
  );
  if (!row) throw new ExamStudentError("Assignment not found.", 404, "EXAM_NOT_FOUND");
  const { rows: [prior] } = await tx.query<{ action: string; new_state: string; recorded_at: ExamTime }>(
    "SELECT action, new_state, recorded_at FROM exam_assignment_actions WHERE assignment_id = $1 AND request_key = $2",
    [assignmentId, input.requestKey],
  );
  if (prior) {
    if (prior.action !== input.action) throw new ExamStudentError("This request key was used for another action.", 409, "EXAM_ACTION_KEY_USED");
    return { state: prior.new_state, recordedAt: examIso(prior.recorded_at) };
  }
  const next = { close: "closed", cancel: "cancelled", archive: "archived" }[input.action];
  if (next === row.state) return { state: row.state };
  if (input.action === "archive" ? !["closed", "cancelled"].includes(row.state) : row.state !== "published") {
    throw new ExamStudentError("This assignment cannot make that transition.", 409, "EXAM_TRANSITION_INVALID");
  }
  if (input.action === "cancel") {
    const { rows: [attempts] } = await tx.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT FROM exam_attempts WHERE assignment_id = $1) AS exists", [assignmentId],
    );
    if (attempts?.exists) throw new ExamStudentError("Attempts have already started. Close the assignment instead.", 409, "EXAM_ALREADY_STARTED");
  }
  const now = await examClock(tx);
  await tx.query(
    `UPDATE classroom_assignments SET state = $2, closed_at = COALESCE(closed_at, $3),
       archived_at = CASE WHEN $2 = 'archived' THEN $3 ELSE NULL END WHERE id = $1`,
    [assignmentId, next, now],
  );
  await tx.query(
    `UPDATE exam_retake_grants SET revoked_at = $2 WHERE assignment_id = $1
       AND remaining_attempts > 0 AND revoked_at IS NULL AND expires_at > $2`,
    [assignmentId, now],
  );
  await tx.query(
    `INSERT INTO exam_assignment_actions (id, assignment_id, teacher_id, request_key, action, previous_state, new_state, recorded_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [randomUUID(), assignmentId, teacherId, input.requestKey, input.action, row.state, next, now],
  );
  return { state: next, recordedAt: now.toISOString() };
}
