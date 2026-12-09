import "server-only";
import { randomUUID } from "node:crypto";
import { gradeAssessmentQuestions } from "@/lib/gemini/evaluator-and-planner";
import { normalizeOptionText, resolveMcqOptionIndex } from "@/lib/evaluation/mcq";
import type { StudentAnswerInput } from "@/lib/schemas";
import { restrictedGradeSchema, type ExamGrade } from "./completion-contracts";
import { examClock } from "./finalizer";
import type { ExamTransaction } from "./publication-store";
import { examAnswerSchema } from "./student-contracts";
import { readExamSnapshot, type ExamSnapshot } from "./student-store";
import { recoverySchemaReady } from "./recovery-store";
import { isObjectiveExamPaper } from "./hosted-config";

const MAX_RUNS = 3;
export type GradingLease = { attemptId: string; token: string; run: number };
export type ExamWorkScope = { assignmentId: string; attemptId?: never } | { attemptId: string; assignmentId?: never };

export async function claimExamGrading(tx: ExamTransaction, scope?: ExamWorkScope, objectiveOnly = false): Promise<GradingLease | null> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('unitest-exam-grading-claim', 0))");
  const now = await examClock(tx);
  await tx.query(
    `UPDATE exam_grading_jobs SET state = 'needs_review', lease_token = NULL, lease_expires_at = NULL,
          failure_code = 'grading_unavailable'
        WHERE attempt_id IN (SELECT j.attempt_id FROM exam_grading_jobs j WHERE j.state = 'running'
          AND j.lease_expires_at <= $1 AND j.run_count >= $2
          AND ($3::uuid IS NULL OR EXISTS (SELECT FROM exam_attempts a WHERE a.id = j.attempt_id AND a.assignment_id = $3))
          AND ($4::uuid IS NULL OR j.attempt_id = $4)
          ORDER BY j.lease_expires_at LIMIT 12 FOR UPDATE OF j SKIP LOCKED)`,
    [now, MAX_RUNS, scope?.assignmentId ?? null, scope?.attemptId ?? null],
  );
  const token = randomUUID();
  const { rows: [row] } = await tx.query<{ attempt_id: string; run_count: number }>(
    `WITH due AS (
       SELECT j.attempt_id FROM exam_grading_jobs j WHERE j.run_count < $2 AND (
         (j.state IN ('queued', 'retry') AND j.next_run_at <= $1) OR
         (j.state = 'running' AND j.lease_expires_at <= $1))
       AND (SELECT count(*) FROM exam_grading_jobs WHERE state = 'running' AND lease_expires_at > $1) < 2
       AND ($4::uuid IS NULL OR EXISTS (SELECT FROM exam_attempts a WHERE a.id = j.attempt_id AND a.assignment_id = $4))
       AND ($5::uuid IS NULL OR j.attempt_id = $5)
       AND (NOT $6::boolean OR EXISTS (
         SELECT FROM exam_attempts a JOIN exam_paper_snapshots s ON s.id = a.snapshot_id
         WHERE a.id = j.attempt_id AND NOT EXISTS (
           SELECT FROM jsonb_array_elements(s.content->'questions') question
           WHERE question->>'type' NOT IN ('mcq', 'true_false')
         )
       ))
       ORDER BY j.next_run_at, j.attempt_id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE exam_grading_jobs j SET state = 'running', run_count = j.run_count + 1,
       lease_token = $3, lease_expires_at = $1::timestamptz + interval '90 seconds'
     FROM due WHERE j.attempt_id = due.attempt_id RETURNING j.attempt_id, j.run_count`,
    [now, MAX_RUNS, token, scope?.assignmentId ?? null, scope?.attemptId ?? null, objectiveOnly],
  );
  return row ? { attemptId: row.attempt_id, token, run: row.run_count } : null;
}

export async function loadExamGradingInput(tx: ExamTransaction, lease: GradingLease) {
  const { rows: [snapshot] } = await tx.query<ExamSnapshot>(
    `SELECT s.schema_version, s.content, s.source_revision, s.question_count, s.max_marks
       FROM exam_attempts a JOIN exam_paper_snapshots s ON s.id = a.snapshot_id
       JOIN exam_grading_jobs j ON j.attempt_id = a.id
       WHERE a.id = $1 AND a.state = 'finalized' AND j.state = 'running'
         AND j.lease_token = $2 AND j.lease_expires_at > clock_timestamp()`, [lease.attemptId, lease.token],
  );
  if (!snapshot) throw new Error("Grading lease or snapshot unavailable");
  const { rows: answers } = await tx.query<{ question_id: string; value: unknown }>(
    "SELECT question_id, value FROM exam_answers WHERE attempt_id = $1", [lease.attemptId],
  );
  const attachments = await recoverySchemaReady(tx) ? (await tx.query<{ question_id: string; mime_type: string; base64_data: string }>(
    "SELECT question_id, mime_type, encode(content, 'base64') AS base64_data FROM exam_answer_attachments WHERE attempt_id = $1",
    [lease.attemptId],
  )).rows : [];
  return { snapshot: readExamSnapshot(snapshot), answers, attachments };
}

export async function gradeExam(
  input: Omit<Awaited<ReturnType<typeof loadExamGradingInput>>, "attachments"> &
    Partial<Pick<Awaited<ReturnType<typeof loadExamGradingInput>>, "attachments">>, signal?: AbortSignal, deadlineAt?: number,
): Promise<ExamGrade> {
  const saved = new Map(input.answers.map(row => [row.question_id, examAnswerSchema.parse(row.value)]));
  const attachments = new Map((input.attachments ?? []).map(row => [row.question_id, row]));
  const questions = input.snapshot.questions.map(question => question.type === "true_false" && !question.options.length
    ? { ...question, options: ["True", "False"] } : question);
  const answers: StudentAnswerInput[] = questions.flatMap(question => {
    const answer = saved.get(question.id);
    if (question.type === "mcq" && resolveMcqOptionIndex(question.options, question.correctAnswer) < 0) {
      throw new Error("Unresolved published option key");
    }
    const attachment = attachments.get(question.id);
    if (attachment && question.type !== "mcq" && question.type !== "true_false") {
      return [{ questionId: question.id, responseText: answer?.kind === "text" ? answer.text : "",
        handwrittenImage: { fileName: "exam-answer", mimeType: attachment.mime_type,
          base64Data: Buffer.from(attachment.base64_data, "base64").toString("base64") } }];
    }
    if (!answer || answer.kind === "blank") return [];
    if (answer.kind === "text") return [{ questionId: question.id, responseText: answer.text }];
    const index = Number(answer.optionId.slice("option-".length)) - 1;
    const option = question.options[index];
    if (!option || (question.type === "mcq" && resolveMcqOptionIndex(question.options, option) !== index)) {
      throw new Error("Unresolved published answer selection");
    }
    return [{ questionId: question.id, responseText: option }];
  });
  const gradingQuestions = questions.map(question => {
    if (question.type !== "true_false") return question;
    const index = resolveMcqOptionIndex(question.options, question.correctAnswer);
    const correctAnswer = question.options[index];
    if (!correctAnswer) throw new Error("Unresolved published true/false key");
    return { ...question, correctAnswer: normalizeOptionText(correctAnswer) === "true" ? "True" :
      normalizeOptionText(correctAnswer) === "false" ? "False" : correctAnswer };
  });
  const evaluations = await gradeAssessmentQuestions(gradingQuestions, answers, signal, deadlineAt, true);
  return restrictedGradeSchema.parse({
    totalMarks: questions.reduce((sum, question) => sum + question.maxMarks, 0),
    awardedMarks: Math.round(evaluations.reduce((sum, grade) => sum + grade.marksAwarded, 0) * 100) / 100,
    method: questions.some((question, index) => question.type !== "mcq" && question.type !== "true_false"
      && evaluations[index]?.correctness !== "unanswered") ? "rubric" : "objective",
    questions: gradingQuestions.map((q, index) => ({
      id: q.id, text: q.questionText, type: q.type, options: q.options,
      correctAnswer: q.type === "mcq" || q.type === "true_false" ? q.correctAnswer : q.expectedAnswer,
      evaluation: evaluations[index],
    })),
  });
}

export async function gradeObjectiveExam(input: Awaited<ReturnType<typeof loadExamGradingInput>>) {
  if (!isObjectiveExamPaper(input.snapshot.questions) || input.attachments.length ||
      input.answers.some(row => examAnswerSchema.parse(row.value).kind === "text")) {
    throw new Error("This grading request is limited to objective answers.");
  }
  return gradeExam(input);
}

export async function finishExamGrading(tx: ExamTransaction, lease: GradingLease, grade: ExamGrade | null) {
  const now = await examClock(tx);
  const nextState = grade ? "graded" : lease.run >= MAX_RUNS ? "needs_review" : "retry";
  const nextRun = new Date(+now + 60_000 * 2 ** (lease.run - 1));
  const { rows } = await tx.query<{ attempt_id: string }>(
    `UPDATE exam_grading_jobs SET state = $3, next_run_at = $4, lease_token = NULL, lease_expires_at = NULL,
          failure_code = $5 WHERE attempt_id = $1 AND state = 'running' AND lease_token = $2
          AND lease_expires_at > clock_timestamp() RETURNING attempt_id`,
    [lease.attemptId, lease.token, nextState, grade ? now : nextRun, grade ? null : "grading_unavailable"],
  );
  if (!rows.length) return "lease_lost";
  if (grade) {
    await tx.query("INSERT INTO exam_results (attempt_id, schema_version, grading_payload, graded_at) VALUES ($1, 1, $2::jsonb, $3)",
      [lease.attemptId, JSON.stringify(restrictedGradeSchema.parse(grade)), now]);
  }
  return nextState;
}
