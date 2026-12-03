import { NextResponse } from "next/server";
import { AuthError, requireVerifiedTeacher } from "@/lib/auth/service";
import { getAuthorizedClassroomAnalytics } from "@/lib/classrooms/service";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const teacher = await requireVerifiedTeacher();
    const { id } = await context.params;

    const overview = await getAuthorizedClassroomAnalytics(teacher, id);
    return NextResponse.json(overview, { status: 200 });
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
