import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { AuthError, requireAuthenticatedUser } from "@/lib/auth/service";
import { ClassroomIdSchema } from "@/lib/classrooms/consent";
import { setClassroomConsent } from "@/lib/classrooms/service";
import { CsrfValidationError, PayloadTooLargeError, readValidatedJsonBody, verifyCsrfOrigin } from "@/lib/security";

export const runtime = "nodejs";

const id = z.string().min(1).max(100);
const ConsentRequest = z.object({
  classroomId: ClassroomIdSchema,
  enrollmentId: id,
  expectedConsentId: id.nullable(),
  granted: z.boolean(),
  policyVersion: z.number().int().positive(),
}).strict();

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const student = await requireAuthenticatedUser(["student"]);
    const input = ConsentRequest.parse(await readValidatedJsonBody(request, 4096));
    const enrollment = await setClassroomConsent(student, input);
    return NextResponse.json({ enrollment });
  } catch (error) {
    if (error instanceof AuthError || error instanceof CsrfValidationError || error instanceof PayloadTooLargeError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    if (error instanceof SyntaxError || error instanceof ZodError) {
      return NextResponse.json({ error: "Review and confirm the classroom sharing settings." }, { status: 400 });
    }
    return NextResponse.json({ error: "Failed to update classroom sharing." }, { status: 500 });
  }
}
