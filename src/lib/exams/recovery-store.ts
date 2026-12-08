import "server-only";
import type { ExamTransaction } from "./publication-store";
import {
  EXAM_INTERRUPTED_MS, EXAM_RECOVERY_MS, EXAM_RECOVERY_SCHEMA, type ExamContact,
} from "./recovery-contracts";

export type ContactRow = {
  id: string;
  last_seen_at: Date | string;
  deadline_at: Date | string;
  lease_epoch: string | number;
  state: string;
};

export async function recoverySchemaReady(tx: ExamTransaction) {
  const { rows: [row] } = await tx.query<{ ready: boolean }>(
    "SELECT EXISTS (SELECT FROM schema_migrations WHERE version = $1) AS ready", [EXAM_RECOVERY_SCHEMA],
  );
  return row?.ready === true;
}

export function contactState(attempt: ContactRow, now: Date): ExamContact {
  const last = new Date(attempt.last_seen_at);
  const deadline = new Date(attempt.deadline_at);
  const recoverAt = +last + EXAM_INTERRUPTED_MS;
  const cutoff = Math.min(+deadline, +last + EXAM_RECOVERY_MS);
  return {
    state: attempt.state === "interrupted" || +now >= recoverAt ? "interrupted" : "in_progress",
    serverNow: now.toISOString(), deadlineAt: deadline.toISOString(), lastSeenAt: last.toISOString(),
    recoverAt: new Date(recoverAt).toISOString(), recoveryUntil: new Date(cutoff).toISOString(),
  };
}

export async function recordExamInterruption(tx: ExamTransaction, attempt: ContactRow, now: Date) {
  const contact = contactState(attempt, now);
  if (contact.state !== "interrupted" || contact.recoverAt > contact.recoveryUntil) return;
  await tx.query(
    `INSERT INTO exam_interruptions (attempt_id, lease_epoch, last_contact_at, interrupted_at, recovery_cutoff)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [attempt.id, attempt.lease_epoch, contact.lastSeenAt, contact.recoverAt, contact.recoveryUntil],
  );
  if (attempt.state === "in_progress") {
    await tx.query("UPDATE exam_attempts SET state = 'interrupted', recovery_until = $2 WHERE id = $1",
      [attempt.id, contact.recoveryUntil]);
  }
}

export async function touchExamContact(tx: ExamTransaction, attempt: ContactRow, now: Date) {
  if (+now - +new Date(attempt.last_seen_at) < 5_000) return contactState(attempt, now);
  await tx.query("UPDATE exam_attempts SET last_seen_at = $2 WHERE id = $1", [attempt.id, now]);
  return contactState({ ...attempt, last_seen_at: now }, now);
}
