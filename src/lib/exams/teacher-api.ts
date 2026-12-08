import "server-only";
import { z } from "zod";
import { AuthError, requireVerifiedTeacher } from "@/lib/auth/service";
import { DatabaseConfigError, getDatabaseAdapter } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { CsrfValidationError, enforceDistributedRateLimit, PayloadTooLargeError } from "@/lib/security";
import { examPublicationEnabled } from "./publication-gate";
import type { ExamTransaction } from "./publication-store";
import { examResponse, verifyExamOrigin } from "./student-api";
import { ExamStudentError } from "./student-store";

export function teacherInput<T>(schema: z.ZodType<T>, input: unknown) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ExamStudentError("Invalid examination request.", 400, "EXAM_INVALID_INPUT");
  return parsed.data;
}

export function teacherParams(request: Request) {
  const params = new URL(request.url).searchParams;
  const result = Object.fromEntries(params.entries());
  if (Object.keys(result).length !== params.size) throw new ExamStudentError("Duplicate query parameters.", 400, "EXAM_INVALID_INPUT");
  return result;
}

export function teacherDownload(data: BodyInit, contentType: string, filename: string, next?: number, continuation?: { cursor?: string | null; truncated?: boolean }) {
  return new Response(data, { headers: {
    "Cache-Control": "private, no-store, no-transform", "Vercel-CDN-Cache-Control": "no-store",
    "Content-Type": contentType, "Content-Disposition": `attachment; filename="${filename}"`,
    "X-Content-Type-Options": "nosniff", ...(next ? { "X-Next-Page": String(next) } : {}),
    ...(continuation?.cursor ? { "X-Next-Cursor": continuation.cursor } : {}),
    ...(continuation?.truncated ? { "X-Results-Truncated": "true" } : {}),
  } });
}

export async function teacherExamRequest(
  request: Request, mutation: boolean,
  operation: (tx: ExamTransaction, teacherId: string) => Promise<object | Response>,
  profile: "analytics" | "export" | "grading_retry" | "standard" = "standard",
) {
  if (!examPublicationEnabled(request.url)) return examResponse({ error: "Not found." }, 404);
  try {
    if (mutation) verifyExamOrigin(request);
    const teacher = await requireVerifiedTeacher();
    const db = getDatabaseAdapter();
    if (!(db instanceof PostgresDatabaseAdapter)) return examResponse({ error: "Examinations require PostgreSQL." }, 503);
    const policy = { analytics: 30, export: 15, grading_retry: 5, standard: mutation ? 10 : 90 };
    const bucket = profile === "standard" ? (mutation ? "write" : "read") : profile;
    const rate = await enforceDistributedRateLimit(`exam_teacher_${bucket}:${teacher.uid}`, policy[profile]);
    if (!rate.allowed) return examResponse({ error: "Please wait before trying again." }, 429,
      { "Retry-After": String(rate.retryAfterSeconds) });
    const data = await db.withExamStudentTransaction(tx => operation(tx, teacher.uid));
    return data instanceof Response ? data : examResponse(data);
  } catch (error) {
    if (error instanceof ExamStudentError) return examResponse({ error: error.message, code: error.code }, error.status);
    if (error instanceof AuthError || error instanceof CsrfValidationError || error instanceof PayloadTooLargeError) {
      return examResponse({ error: error.message, code: error.code }, error.statusCode);
    }
    if (error instanceof SyntaxError) return examResponse({ error: "Invalid JSON payload." }, 400);
    if (error instanceof DatabaseConfigError) return examResponse({ error: "Examination storage is unavailable." }, 503);
    return examResponse({ error: "Teacher examination request could not be completed." }, 500);
  }
}
