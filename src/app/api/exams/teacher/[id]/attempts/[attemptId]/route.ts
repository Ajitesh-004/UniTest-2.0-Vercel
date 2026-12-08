import { z } from "zod";
import { readExamBody } from "@/lib/exams/student-api";
import { examId } from "@/lib/exams/student-contracts";
import { teacherDownload, teacherExamRequest, teacherInput, teacherParams } from "@/lib/exams/teacher-api";
import { reviewTeacherIncident, teacherExamAttachment, teacherExamAttempt } from "@/lib/exams/teacher-attempt-store";
import { reviewMutation } from "@/lib/exams/teacher-contracts";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string; attemptId: string }> };
const ids = z.strictObject({ id: examId, attemptId: examId });
const detailQuery = z.union([
  z.strictObject({ page: z.coerce.number().int().min(1).max(100).default(1) }),
  z.strictObject({ attachment: z.string().min(1).max(100) }),
]);

export function GET(request: Request, { params }: Context) {
  return teacherExamRequest(request, false, async (tx, teacher) => {
    const { id, attemptId } = teacherInput(ids, await params);
    const query = teacherInput(detailQuery, teacherParams(request));
    if ("page" in query) return teacherExamAttempt(tx, teacher, id, attemptId, query.page);
    const file = await teacherExamAttachment(tx, teacher, id, attemptId, query.attachment);
    return teacherDownload(file.bytes.buffer, file.mime, `exam-answer.${file.mime.split("/")[1]}`);
  });
}

export function POST(request: Request, { params }: Context) {
  return teacherExamRequest(request, true, async (tx, teacher) => {
    const { id, attemptId } = teacherInput(ids, await params);
    return reviewTeacherIncident(tx, teacher, id, attemptId, await readExamBody(request, reviewMutation));
  });
}
