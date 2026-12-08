import "server-only";
import { NextResponse } from "next/server";
import type { z } from "zod";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { DatabaseConfigError, getDatabaseAdapter } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { examPublicationEnabled } from "@/lib/exams/publication-gate";
import type { ExamTransaction } from "@/lib/exams/publication-store";
import { ExamStudentError } from "@/lib/exams/student-store";
import { EXAM_COMPLETION_SCHEMA, reconcileDueExams } from "@/lib/exams/finalizer";
import { EXAM_INTEGRITY_SCHEMA } from "@/lib/exams/integrity-contracts";
import { EXAM_RECOVERY_SCHEMA } from "@/lib/exams/recovery-contracts";
import {
  CsrfValidationError, enforceDistributedRateLimit, PayloadTooLargeError,
  readValidatedJsonBody, verifyCsrfOrigin,
} from "@/lib/security";

export function verifyExamOrigin(request: Request) {
  const supplied = request.headers.get("origin")?.trim() || request.headers.get("referer")?.trim();
  if (!supplied) {
    throw new CsrfValidationError("Examination actions require a same-origin Origin or Referer header.");
  }
  // Next can normalize the request URL behind a proxy. Use the configured
  // application origin via the same validator used by other mutations.
  verifyCsrfOrigin(request);
}

export function examResponse(body: object, status = 200, headers?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: {
    "Cache-Control": "private, no-store, no-transform", "Vercel-CDN-Cache-Control": "no-store", ...headers,
  } });
}

export async function readExamBody<T>(request: Request, schema: z.ZodType<T>, maxBytes = 32 * 1024): Promise<T> {
  const parsed = schema.safeParse(await readValidatedJsonBody(request, maxBytes));
  if (!parsed.success) throw new ExamStudentError("Invalid examination request.", 400, "EXAM_INVALID_INPUT");
  return parsed.data;
}

export async function studentExamRequest(
  request: Request, action: "read" | "consent" | "start" | "save" | "submit" | "incident" | "heartbeat" | "recover" | "attachment",
  operation: (tx: ExamTransaction, studentId: string) => Promise<{ body: object | string; status?: number }>,
) {
  if (!examPublicationEnabled(request.url)) return examResponse({ error: "Not found." }, 404);
  const timing = process.env.UNITEST_DISPOSABLE_WIRE === "1" && process.env.UNITEST_EXAM_BENCH_TRACE === "1" ? new Map<string, number>() : null;
  let last = performance.now();
  const mark = (phase: string) => {
    if (!timing) return;
    const now = performance.now();
    timing.set(phase, now - last);
    last = now;
  };
  const respond = (response: Response) => {
    mark("response");
    if (timing) response.headers.set("Server-Timing", [...timing].map(([phase, ms]) => `${phase};dur=${ms.toFixed(1)}`).join(", "));
    return response;
  };
  try {
    if (action !== "read") verifyExamOrigin(request);
    const student = await requireVerifiedUser(["student"]);
    mark("auth");
    const db = getDatabaseAdapter();
    if (!(db instanceof PostgresDatabaseAdapter)) return examResponse({ error: "Examinations require PostgreSQL." }, 503);
    const budget = { read: 90, consent: 10, start: 10, save: 60, submit: 10, incident: 10, heartbeat: 24, recover: 10, attachment: 10 }[action];
    const rate = await enforceDistributedRateLimit(`exam_student_${action}:${student.uid}`, budget);
    mark("rate");
    if (!rate.allowed) return examResponse({ error: "Please wait before trying again.", code: "EXAM_RATE_LIMIT" }, 429,
      { "Retry-After": String(rate.retryAfterSeconds) });
    // Commit reconciliation independently even if the requested operation is rejected.
    await db.withExamStudentTransaction(async tx => {
      const { rows } = await tx.query<{ version: string }>(
        "SELECT version FROM schema_migrations WHERE version = ANY($1)",
        [[EXAM_COMPLETION_SCHEMA, EXAM_INTEGRITY_SCHEMA, EXAM_RECOVERY_SCHEMA]],
      );
      const versions = new Set(rows.map(row => row.version));
      if (!versions.has(EXAM_INTEGRITY_SCHEMA)) throw new ExamStudentError("Examination integrity storage is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
      if (!versions.has(EXAM_RECOVERY_SCHEMA)) throw new ExamStudentError("Examination recovery storage is unavailable.", 503, "EXAM_SCHEMA_REQUIRED");
      if (versions.has(EXAM_COMPLETION_SCHEMA)) await reconcileDueExams(tx, student.uid, 2, true);
    });
    mark("reconcile");
    const { body, status } = await db.withExamStudentTransaction(tx => operation(tx, student.uid));
    mark("operation");
    if (typeof body === "string") return respond(new Response(body, { headers: {
      "Cache-Control": "private, no-store, no-transform", "Vercel-CDN-Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": 'attachment; filename="examination-result.txt"',
      "X-Content-Type-Options": "nosniff",
    } }));
    return respond(examResponse(body, status));
  } catch (error) {
    if (error instanceof ExamStudentError) return respond(examResponse({ error: error.message, code: error.code,
      currentRevision: error.currentRevision }, error.status));
    if (error instanceof AuthError || error instanceof CsrfValidationError || error instanceof PayloadTooLargeError) {
      return examResponse({ error: error.message, code: error.code }, error.statusCode);
    }
    if (error instanceof SyntaxError) return examResponse({ error: "Invalid JSON payload." }, 400);
    if (error instanceof DatabaseConfigError) return examResponse({ error: "Examination storage is unavailable." }, 503);
    return examResponse({ error: "Examination request could not be completed." }, 500);
  }
}
