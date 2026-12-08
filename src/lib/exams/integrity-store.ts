import "server-only";
import type { IntegrityEvent } from "./integrity-contracts";
import { EXAM_INTEGRITY_SCHEMA } from "./integrity-contracts";
import type { ExamTransaction } from "./publication-store";

export const integrityReasons: Record<IntegrityEvent, string> = {
  fullscreen_exit: "Examination fullscreen ended.",
  hidden: "The examination document became hidden.",
  copy: "A restricted copy event was observed in the examination.",
  cut: "A restricted cut event was observed in the examination.",
  paste: "A restricted paste event was observed in the examination.",
};

export async function integritySchemaReady(tx: ExamTransaction) {
  const { rows: [row] } = await tx.query<{ ready: boolean }>(
    "SELECT EXISTS (SELECT FROM schema_migrations WHERE version = $1) AS ready", [EXAM_INTEGRITY_SCHEMA],
  );
  return row?.ready === true;
}
