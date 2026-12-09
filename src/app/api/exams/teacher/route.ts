import { teacherExamRequest, teacherInput, teacherParams } from "@/lib/exams/teacher-api";
import { assignmentQuery } from "@/lib/exams/teacher-contracts";
import { teacherAssignments } from "@/lib/exams/teacher-dashboard-store";
import { logHostedExamDiagnostics } from "@/lib/exams/hosted-diagnostics";

export const runtime = "nodejs";

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("previewActivationCheck") === "1") {
    await logHostedExamDiagnostics(request);
    return new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store, no-transform" } });
  }
  return teacherExamRequest(request, false, (tx, teacher) =>
    teacherAssignments(tx, teacher, teacherInput(assignmentQuery, teacherParams(request))));
}
