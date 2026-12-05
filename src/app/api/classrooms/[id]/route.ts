import { NextResponse } from "next/server";
import { AuthError, requireVerifiedTeacher } from "@/lib/auth/service";
import { ClassroomIdSchema } from "@/lib/classrooms/consent";
import { getAuthorizedClassroomAnalytics } from "@/lib/classrooms/service";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const teacher = await requireVerifiedTeacher();
    const { id } = await context.params;
    if (!ClassroomIdSchema.safeParse(id).success) return NextResponse.json({ error: "Classroom not found." }, { status: 404 });

    const overview = await getAuthorizedClassroomAnalytics(teacher, id);
    return NextResponse.json(overview, { status: 200, headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Failed to load classroom analytics." },
      { status: 500 }
    );
  }
}
