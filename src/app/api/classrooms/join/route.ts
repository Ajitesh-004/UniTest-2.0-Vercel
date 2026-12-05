import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { AuthError, requireAuthenticatedUser } from "@/lib/auth/service";
import { ClassroomIdSchema } from "@/lib/classrooms/consent";
import { joinClassroomWithCode, reviewClassroomEnrollment } from "@/lib/classrooms/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";

export const runtime = "nodejs";

const enrollmentCode = z.string().trim().toUpperCase().regex(/^UT-[A-HJ-NP-Z2-9]{6}$/);
const JoinSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("review"), enrollmentCode }).strict(),
  z.object({ action: z.literal("join"), enrollmentCode, classroomId: ClassroomIdSchema, confirmed: z.literal(true) }).strict(),
]);

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const student = await requireAuthenticatedUser(["student"]);
    const rate = await enforceDistributedRateLimit(
      `classroom_join:${student.uid}`,
      12
    );
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Too many join attempts. Please wait ${rate.retryAfterSeconds}s.` },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
      );
    }
    const body = await readValidatedJsonBody(request, 16 * 1024);
    const parsed = JoinSchema.parse(body);

    if (parsed.action === "review") {
      return NextResponse.json({ classroom: await reviewClassroomEnrollment(student, parsed.enrollmentCode) });
    }
    const enrollment = await joinClassroomWithCode(student, parsed);
    return NextResponse.json({ enrollment }, { status: 200 });
  } catch (err) {
    if (err instanceof CsrfValidationError || err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof SyntaxError || err instanceof ZodError) {
      return NextResponse.json(
        { error: "Enter a valid code and confirm the classroom before joining." },
        { status: 400 }
      );
    }
    if (err instanceof AuthError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof DatabaseConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: "Failed to join classroom." },
      { status: 500 }
    );
  }
}
