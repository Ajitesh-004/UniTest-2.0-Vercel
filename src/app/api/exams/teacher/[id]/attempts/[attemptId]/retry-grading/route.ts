import { z } from "zod";
import { readExamBody } from "@/lib/exams/student-api";
import { examId } from "@/lib/exams/student-contracts";
import { teacherExamRequest, teacherInput } from "@/lib/exams/teacher-api";
import { retryTeacherGrading } from "@/lib/exams/teacher-attempt-store";
import { gradingRetryMutation } from "@/lib/exams/teacher-contracts";

export const runtime = "nodejs";
const ids = z.strictObject({ id: examId, attemptId: examId });

export function POST(request: Request, { params }: { params: Promise<{ id: string; attemptId: string }> }) {
  return teacherExamRequest(request, true, async (tx, teacher) => {
    const { id, attemptId } = teacherInput(ids, await params);
    return retryTeacherGrading(tx, teacher, id, attemptId, await readExamBody(request, gradingRetryMutation));
  }, "grading_retry");
}
