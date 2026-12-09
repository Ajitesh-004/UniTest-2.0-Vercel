import { teacherExamRequest, teacherInput, teacherParams } from "@/lib/exams/teacher-api";
import { assignmentQuery } from "@/lib/exams/teacher-contracts";
import { teacherAssignments } from "@/lib/exams/teacher-dashboard-store";

export const runtime = "nodejs";

export function GET(request: Request) {
  return teacherExamRequest(request, false, (tx, teacher) =>
    teacherAssignments(tx, teacher, teacherInput(assignmentQuery, teacherParams(request))));
}
