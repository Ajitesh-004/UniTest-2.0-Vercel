import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { AuthError, requireAuthenticatedUser } from "@/lib/auth/service";
import { joinClassroomWithCode } from "@/lib/classrooms/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";

export const runtime = "nodejs";

const JoinSchema = z.object({
  enrollmentCode: z.string().min(4).max(20),
  shareAssessments: z.boolean().optional().default(true),
});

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
        { error: "Please enter a valid classroom enrollment code." },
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
