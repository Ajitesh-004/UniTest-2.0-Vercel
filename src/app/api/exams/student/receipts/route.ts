import { studentExamRequest } from "@/lib/exams/student-api";
import { listExamReceipts } from "@/lib/exams/result-store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return studentExamRequest(request, "read", async (tx, studentId) => ({
    body: { receipts: await listExamReceipts(tx, studentId) },
  }));
}
