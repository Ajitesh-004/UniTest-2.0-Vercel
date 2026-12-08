import { studentExamRequest } from "@/lib/exams/student-api";
import { discoverAssignments } from "@/lib/exams/student-store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return studentExamRequest(request, "read", async (tx, studentId) => ({
    body: { assignments: await discoverAssignments(tx, studentId) },
  }));
}
