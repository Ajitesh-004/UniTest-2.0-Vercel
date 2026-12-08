import { readExamBody, studentExamRequest } from "@/lib/exams/student-api";
import { heartbeatSchema, recoverExamSchema } from "@/lib/exams/recovery-contracts";
import { heartbeatExam, recoverExam } from "@/lib/exams/student-store";
import { examId } from "@/lib/exams/student-contracts";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string; operation: string }> }) {
  const { id, operation } = await context.params;
  return studentExamRequest(request, operation === "heartbeat" ? "heartbeat" : operation === "recover" ? "recover" : "attachment",
    async (tx, studentId) => {
      if (!examId.safeParse(id).success) return { body: { error: "Not found." }, status: 404 };
      switch (operation) {
        case "heartbeat":
          return { body: { contact: await heartbeatExam(tx, studentId, id, await readExamBody(request, heartbeatSchema)) } };
        case "recover":
          return { body: { attempt: await recoverExam(tx, studentId, id, await readExamBody(request, recoverExamSchema)) } };
        case "attachment":
          return { status: 410, body: { code: "EXAM_ATTACHMENTS_DISABLED", error: "Monitored exams accept typed answers only for written questions." } };
        default:
          return { body: { error: "Not found." }, status: 404 };
      }
    });
}
