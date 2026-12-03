import "server-only";
import crypto from "node:crypto";
import { AuthError } from "@/lib/auth/service";
import { getDatabaseAdapter } from "@/lib/db/adapter";
import type {
  Classroom,
  ConceptMasteryRecord,
  Enrollment,
  UserProfile,
} from "@/lib/schemas";
import { createId } from "@/lib/utils";

/**
 * Classroom Enrollment & Scoped Teacher-Student Academic Analytics Service.
 *
 * Strict Privacy & Authorization Rules:
 * 1. Only verified teachers (`role === "teacher" && teacherVerified === true`) can create
 *    classrooms or inspect classroom analytics.
 * 2. Teachers can ONLY inspect classrooms they created (`classroom.teacherId === teacher.uid`).
 * 3. Teachers can ONLY see academic records of students currently enrolled in that classroom,
 *    and ONLY when both `enrollment.shareAssessments` and `student.shareProgressWithClassrooms`
 *    are enabled, and ONLY for assessments marked `sharedWithClassroom !== false && !isPreview`.
 * 4. Private student self-practice assessments and private AI Tutor conversations are NEVER
 *    queried or returned to teachers.
 */

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateEnrollmentCode(): string {
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return `UT-${suffix}`;
}

export async function createClassroomForTeacher(
  teacher: UserProfile,
  input: {
    name: string;
    subject: string;
    academicLevel?: string;
    description?: string;
  }
): Promise<Classroom> {
  if (teacher.role !== "teacher") {
    throw new AuthError(
      "Only teacher accounts can create classrooms.",
      403,
      "FORBIDDEN_ROLE"
    );
  }
  if (!teacher.teacherVerified) {
    throw new AuthError(
      "Please verify your educator account before creating classrooms.",
      403,
      "TEACHER_VERIFICATION_REQUIRED"
    );
  }

  const db = getDatabaseAdapter();
  let code = generateEnrollmentCode();
  for (let i = 0; i < 5; i++) {
    const clash = await db.getClassroomByCode(code);
    if (!clash) break;
    code = generateEnrollmentCode();
  }

  const classroom: Classroom = {
    id: createId("cls"),
    teacherId: teacher.uid,
    teacherName: teacher.fullName,
    name: input.name.trim(),
    subject: input.subject.trim(),
    academicLevel: input.academicLevel?.trim() || "Undergraduate",
    description: input.description?.trim() || "",
    enrollmentCode: code,
    studentCount: 0,
    createdAt: new Date().toISOString(),
  };

  await db.createClassroom(classroom);
  return classroom;
}

export async function joinClassroomWithCode(
  student: UserProfile,
  params: { enrollmentCode: string; shareAssessments?: boolean }
): Promise<Enrollment> {
  if (student.role !== "student") {
    throw new AuthError(
      "Only student accounts can join classrooms using an enrollment code.",
      403,
      "FORBIDDEN_ROLE"
    );
  }

  const db = getDatabaseAdapter();
  const classroom = await db.getClassroomByCode(params.enrollmentCode);
  if (!classroom) {
    throw new AuthError(
      "No classroom found with that enrollment code. Check the code with your teacher.",
      404,
      "CLASSROOM_NOT_FOUND"
    );
  }

  const existing = await db.getEnrollment(classroom.id, student.uid);
  if (existing) {
    return existing;
  }

  const enrollment: Enrollment = {
    id: createId("enr"),
    classroomId: classroom.id,
    classroomName: classroom.name,
    subject: classroom.subject,
    teacherId: classroom.teacherId,
    teacherName: classroom.teacherName,
    studentId: student.uid,
    studentName: student.fullName,
    studentEmail: student.email,
    shareAssessments: params.shareAssessments ?? true,
    joinedAt: new Date().toISOString(),
  };

  await db.createEnrollment(enrollment);
  return enrollment;
}

export async function leaveClassroomEnrollment(
  student: UserProfile,
  classroomId: string
): Promise<void> {
  if (student.role !== "student") {
    throw new AuthError("Only students can leave enrollments.", 403, "FORBIDDEN_ROLE");
  }
  const db = getDatabaseAdapter();
  await db.removeEnrollment(classroomId, student.uid);
}

export interface AuthorizedStudentClassroomSummary {
  studentId: string;
  studentName: string;
  studentEmail: string;
  joinedAt: string;
  sharingEnabled: boolean;
  completedCount: number;
  averageScore: number | null;
  lastCompletedAt: string | null;
  recentResults: {
    id: string;
    assessmentTitle: string;
    subject: string;
    percentage: number;
    totalMarksAwarded: number;
    totalMaxMarks: number;
    submittedAt: string;
  }[];
  topMastery: Pick<
    ConceptMasteryRecord,
    "concept" | "topic" | "status" | "masteryScore"
  >[];
}

export interface ClassroomPerformanceOverview {
  classroom: Classroom;
  summary: {
    enrolledCount: number;
    sharingStudentsCount: number;
    totalSharedCompletions: number;
    classAverageScore: number | null;
    weakestConcepts: { concept: string; avgScore: number; studentCount: number }[];
    commonMisconceptions: { misconception: string; occurrences: number }[];
  };
  students: AuthorizedStudentClassroomSummary[];
}

export async function getAuthorizedClassroomAnalytics(
  teacher: UserProfile,
  classroomId: string
): Promise<ClassroomPerformanceOverview> {
  if (teacher.role !== "teacher") {
    throw new AuthError("Teacher role required.", 403, "FORBIDDEN_ROLE");
  }
  if (!teacher.teacherVerified) {
    throw new AuthError(
      "Educator verification required before accessing student analytics.",
      403,
      "TEACHER_VERIFICATION_REQUIRED"
    );
  }

  const db = getDatabaseAdapter();
  const classroom = await db.getClassroomById(classroomId);
  if (!classroom) {
    throw new AuthError("Classroom not found.", 404, "CLASSROOM_NOT_FOUND");
  }

  if (classroom.teacherId !== teacher.uid) {
    throw new AuthError(
      "Access denied. You can only inspect classrooms that you own.",
      403,
      "FORBIDDEN_CLASSROOM_OWNER"
    );
  }

  const enrollments = await db.listClassroomEnrollments(classroomId);
  const students: AuthorizedStudentClassroomSummary[] = [];

  let totalScoreSum = 0;
  let totalScoreCount = 0;
  let sharingStudentsCount = 0;

  const conceptAccumulator = new Map<
    string,
    { label: string; sum: number; count: number }
  >();
  const misconceptionCounts = new Map<string, number>();

  for (const enr of enrollments) {
    const studentProfile = await db.getUserById(enr.studentId);
    const sharingAllowed = Boolean(
      enr.shareAssessments &&
        (studentProfile?.shareProgressWithClassrooms ?? true)
    );

    if (!sharingAllowed) {
      students.push({
        studentId: enr.studentId,
        studentName: enr.studentName,
        studentEmail: enr.studentEmail,
        joinedAt: enr.joinedAt,
        sharingEnabled: false,
        completedCount: 0,
        averageScore: null,
        lastCompletedAt: null,
        recentResults: [],
        topMastery: [],
      });
      continue;
    }

    sharingStudentsCount += 1;
    const [allStudentResults, mastery] = await Promise.all([
      db.listStudentResults(enr.studentId),
      db.getMasteryProfile(enr.studentId),
    ]);

    // Filter strictly to assessments shared with classrooms (exclude private self-practice & previews)
    const sharedResults = allStudentResults.filter(
      (r) => r.sharedWithClassroom !== false && !r.isPreview
    );

    const completedCount = sharedResults.length;
    const averageScore =
      completedCount > 0
        ? Math.round(
            sharedResults.reduce((s, r) => s + r.percentage, 0) / completedCount
          )
        : null;

    for (const r of sharedResults) {
      totalScoreSum += r.percentage;
      totalScoreCount += 1;
      for (const m of r.misconceptionsSummary) {
        const clean = m.trim();
        if (clean) {
          misconceptionCounts.set(
            clean,
            (misconceptionCounts.get(clean) ?? 0) + 1
          );
        }
      }
    }

    for (const c of mastery) {
      if (c.masteryScore !== null && c.status !== "unassessed") {
        const key = c.concept.toLowerCase();
        const cur = conceptAccumulator.get(key) ?? {
          label: c.concept,
          sum: 0,
          count: 0,
        };
        cur.sum += c.masteryScore;
        cur.count += 1;
        conceptAccumulator.set(key, cur);
      }
    }

    students.push({
      studentId: enr.studentId,
      studentName: enr.studentName,
      studentEmail: enr.studentEmail,
      joinedAt: enr.joinedAt,
      sharingEnabled: true,
      completedCount,
      averageScore,
      lastCompletedAt: sharedResults[0]?.submittedAt ?? null,
      recentResults: sharedResults.slice(0, 8).map((r) => ({
        id: r.id,
        assessmentTitle: r.assessmentTitle,
        subject: r.subject,
        percentage: r.percentage,
        totalMarksAwarded: r.totalMarksAwarded,
        totalMaxMarks: r.totalMaxMarks,
        submittedAt: r.submittedAt,
      })),
      topMastery: mastery.slice(0, 8).map((m) => ({
        concept: m.concept,
        topic: m.topic,
        status: m.status,
        masteryScore: m.masteryScore,
      })),
    });
  }

  const weakestConcepts = Array.from(conceptAccumulator.values())
    .map((c) => ({
      concept: c.label,
      avgScore: Math.round(c.sum / c.count),
      studentCount: c.count,
    }))
    .sort((a, b) => a.avgScore - b.avgScore)
    .slice(0, 6);

  const commonMisconceptions = Array.from(misconceptionCounts.entries())
    .map(([misconception, occurrences]) => ({ misconception, occurrences }))
    .sort((a, b) => b.occurrences - a.occurrences)
    .slice(0, 6);

  return {
    classroom,
    summary: {
      enrolledCount: enrollments.length,
      sharingStudentsCount,
      totalSharedCompletions: totalScoreCount,
      classAverageScore:
        totalScoreCount > 0 ? Math.round(totalScoreSum / totalScoreCount) : null,
      weakestConcepts,
      commonMisconceptions,
    },
    students,
  };
}
