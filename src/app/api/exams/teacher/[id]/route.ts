import { z } from "zod";
import { readExamBody } from "@/lib/exams/student-api";
import { examId } from "@/lib/exams/student-contracts";
import { teacherDownload, teacherExamRequest, teacherInput, teacherParams } from "@/lib/exams/teacher-api";
import { teacherIncidentExport } from "@/lib/exams/teacher-attempt-store";
import { assignmentMutation, participationLabels, submissionQuery } from "@/lib/exams/teacher-contracts";
import { teacherCsv } from "@/lib/exams/teacher-csv";
import { teacherExamOverview, teacherSubmissions } from "@/lib/exams/teacher-dashboard-store";
import { changeTeacherAssignment } from "@/lib/exams/teacher-lifecycle-store";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
const viewSchema = z.enum(["overview", "submissions", "participation", "scores", "incidents"]).default("overview");
const incidentQuery = submissionQuery.pick({ page: true, classroom: true, after: true });

export function GET(request: Request, { params }: Context) {
  const view = new URL(request.url).searchParams.get("view") ?? "overview";
  return teacherExamRequest(request, false, async (tx, teacher) => {
    const id = teacherInput(examId, (await params).id);
    const { view, ...query } = teacherParams(request);
    const kind = teacherInput(viewSchema, view);
    if (kind === "overview") {
      teacherInput(z.strictObject({}), query);
      return teacherExamOverview(tx, teacher, id);
    }
    if (kind === "incidents") {
      const { page, classroom, after } = teacherInput(incidentQuery, query);
      const { rows, hasMore, truncated, nextCursor } = await teacherIncidentExport(tx, teacher, id, page, classroom, after);
      const csv = teacherCsv([["Student", "Classroom", "Attempt", "Observed event", "Recorded UTC", "Elapsed seconds", "Saved answers", "Action"],
        ...rows.map(r => [r.name, r.classroom, r.number, r.event, r.recordedAt, r.elapsed, r.saved, r.action])]);
      return teacherDownload(csv, "text/csv; charset=utf-8", "exam-incidents.csv", hasMore ? page + 1 : undefined, { truncated, cursor: nextCursor });
    }
    const filters = teacherInput(submissionQuery, query);
    if (kind === "submissions") return teacherSubmissions(tx, teacher, id, filters);
    const { submissions, page, hasMore, nextCursor } = await teacherSubmissions(tx, teacher, id, filters, 100, kind === "scores");
    const csv = kind === "scores"
      ? teacherCsv([["Student", "Classroom", "Latest eligible grade", "Maximum marks"],
        ...submissions.map(s => [s.name, s.classroom, s.score?.awarded ?? null, s.score?.possible ?? null])])
      : teacherCsv([["Student", "Classroom", "Latest attempt", "Participation", "Started UTC", "Submitted UTC", "Submission reason"],
        ...submissions.map(s => [s.name, s.classroom, s.attemptNumber, participationLabels[s.status], s.startedAt, s.submittedAt, s.reason])]);
    return teacherDownload(csv, "text/csv; charset=utf-8", `exam-${kind}.csv`, hasMore && page < 100 ? page + 1 : undefined, { cursor: nextCursor, truncated: hasMore && page >= 100 });
  }, view === "overview" ? "analytics" : view === "submissions" ? "standard" : "export");
}

export function POST(request: Request, { params }: Context) {
  return teacherExamRequest(request, true, async (tx, teacher) => changeTeacherAssignment(tx, teacher,
    teacherInput(examId, (await params).id), await readExamBody(request, assignmentMutation)));
}
