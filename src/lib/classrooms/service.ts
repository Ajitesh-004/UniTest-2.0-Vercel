import "server-only";
import crypto from "node:crypto";
import { AuthError } from "@/lib/auth/service";
import { getDatabaseAdapter } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { sharedPracticeSummary } from "./practice-history";
import type {
  AssessmentResult,
  Classroom,
  ClassroomAssessmentContext,
  ClassroomConsent,
  Enrollment,
  UserProfile,
} from "@/lib/schemas";
import { CLASSROOM_CONSENT_POLICY_VERSION } from "@/lib/classrooms/consent";
import { createId } from "@/lib/utils";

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
  assertClassroomTeacher(teacher);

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

export function assertClassroomTeacher(user: UserProfile): void {
  if (user.role !== "teacher") throw new AuthError("Teacher role required.", 403, "FORBIDDEN_ROLE");
  if (!user.emailVerified) throw new AuthError("Verify your email to manage classrooms.", 403, "EMAIL_VERIFICATION_REQUIRED");
}

function assertClassroomStudent(user: UserProfile): void {
  if (user.role !== "student") throw new AuthError("Student role required.", 403, "FORBIDDEN_ROLE");
  if (!user.emailVerified) throw new AuthError("Verify your email to join or share classroom activity.", 403, "EMAIL_VERIFICATION_REQUIRED");
}

export async function reviewClassroomEnrollment(student: UserProfile, code: string) {
  assertClassroomStudent(student);
  const classroom = await getDatabaseAdapter().getClassroomByCode(code);
  if (!classroom) throw new AuthError("Classroom not found. Check the code with your teacher.", 404, "CLASSROOM_NOT_FOUND");
  const { id, name, subject, teacherName } = classroom;
  return { id, name, subject, teacherName };
}

export async function joinClassroomWithCode(
  student: UserProfile,
  params: { enrollmentCode: string; classroomId: string; confirmed: true },
): Promise<Enrollment> {
  if (params.confirmed !== true) throw new AuthError("Confirm the classroom before joining.", 400, "CONFIRMATION_REQUIRED");
  const classroom = await reviewClassroomEnrollment(student, params.enrollmentCode);
  if (classroom.id !== params.classroomId) {
    throw new AuthError("Review the classroom before joining.", 409, "CLASSROOM_CHANGED");
  }
  const db = getDatabaseAdapter();
  const saved = await db.getClassroomById(classroom.id);
  if (!saved || saved.enrollmentCode.toUpperCase() !== params.enrollmentCode.trim().toUpperCase()) {
    throw new AuthError("Review the classroom before joining.", 409, "CLASSROOM_CHANGED");
  }
  return db.createEnrollment({
    id: crypto.randomUUID(),
    classroomId: saved.id,
    classroomName: saved.name,
    subject: saved.subject,
    teacherId: saved.teacherId,
    teacherName: saved.teacherName,
    studentId: student.uid,
    studentName: student.fullName,
    studentEmail: student.email,
    shareAssessments: false,
    joinedAt: new Date().toISOString(),
  });
}

export async function leaveClassroomEnrollment(student: UserProfile, classroomId: string): Promise<void> {
  if (student.role !== "student") throw new AuthError("Student role required.", 403, "FORBIDDEN_ROLE");
  await getDatabaseAdapter().removeEnrollment(classroomId, student.uid);
}

function activeConsent(enrollment: Enrollment): ClassroomConsent | null {
  const consent = enrollment.consent;
  return consent?.granted === true && consent.policyVersion === CLASSROOM_CONSENT_POLICY_VERSION && consent.id &&
    Number.isFinite(Date.parse(consent.recordedAt)) ? consent : null;
}

function matchesMembership(enrollment: Enrollment | null, classroom: Classroom, studentId: string): enrollment is Enrollment {
  return enrollment !== null && enrollment.classroomId === classroom.id &&
    enrollment.teacherId === classroom.teacherId && enrollment.studentId === studentId;
}

export async function setClassroomConsent(
  student: UserProfile,
  input: { classroomId: string; enrollmentId: string; expectedConsentId: string | null; granted: boolean; policyVersion: number },
) {
  if (input.granted) assertClassroomStudent(student);
  else if (student.role !== "student") throw new AuthError("Student role required.", 403, "FORBIDDEN_ROLE");
  if (input.policyVersion !== CLASSROOM_CONSENT_POLICY_VERSION) {
    throw new AuthError("Review the current sharing policy.", 409, "CONSENT_POLICY_CHANGED");
  }
  const db = getDatabaseAdapter();
  const [classroom, enrollment] = await Promise.all([
    db.getClassroomById(input.classroomId),
    db.getEnrollment(input.classroomId, student.uid),
  ]);
  if (!classroom || !matchesMembership(enrollment, classroom, student.uid) || enrollment.id !== input.enrollmentId) {
    throw new AuthError("Active enrollment required.", 404, "ENROLLMENT_NOT_FOUND");
  }
  if ((enrollment.consent?.id ?? null) !== input.expectedConsentId) {
    throw new AuthError("Sharing settings changed. Refresh and try again.", 409, "CONSENT_CHANGED");
  }
  if (input.granted ? activeConsent(enrollment) : enrollment.consent?.granted === false) return enrollment;
  const updated = await db.updateEnrollmentConsent(enrollment, {
    id: crypto.randomUUID(),
    granted: input.granted,
    recordedAt: new Date().toISOString(),
    policyVersion: CLASSROOM_CONSENT_POLICY_VERSION,
  });
  if (!updated) throw new AuthError("Sharing settings changed. Refresh and try again.", 409, "CONSENT_CHANGED");
  return updated;
}

export async function authorizeClassroomAssessment(student: UserProfile, classroomId: string): Promise<ClassroomAssessmentContext> {
  assertClassroomStudent(student);
  const db = getDatabaseAdapter();
  const [classroom, enrollment] = await Promise.all([
    db.getClassroomById(classroomId),
    db.getEnrollment(classroomId, student.uid),
  ]);
  if (!classroom || !matchesMembership(enrollment, classroom, student.uid)) {
    throw new AuthError("Active enrollment required.", 404, "ENROLLMENT_NOT_FOUND");
  }
  const owner = await db.getUserById(classroom.teacherId);
  if (owner?.role !== "teacher" || !owner.emailVerified) {
    throw new AuthError("Classroom sharing is unavailable.", 403, "CLASSROOM_SHARING_UNAVAILABLE");
  }
  const consent = activeConsent(enrollment);
  if (!consent) throw new AuthError("Grant sharing consent for this classroom first.", 403, "CLASSROOM_CONSENT_REQUIRED");
  return { classroomId: classroom.id, teacherId: classroom.teacherId, enrollmentId: enrollment.id, consentId: consent.id };
}

export async function getAuthorizedClassroomAnalytics(teacher: UserProfile, classroomId: string) {
  assertClassroomTeacher(teacher);
  const db = getDatabaseAdapter();
  if (db instanceof PostgresDatabaseAdapter) {
    return db.withExamStudentTransaction(tx => sharedPracticeSummary(tx, teacher.uid, classroomId));
  }
  const classroom = await db.getClassroomById(classroomId);
  if (!classroom) throw new AuthError("Classroom not found.", 404, "CLASSROOM_NOT_FOUND");
  if (classroom.teacherId !== teacher.uid) {
    throw new AuthError("You can only inspect classrooms you own.", 403, "FORBIDDEN_CLASSROOM_OWNER");
  }

  const enrollments = await db.listClassroomEnrollments(classroom.id);
  const resultsByEnrollment = new Map<string, { consentId: string; results: AssessmentResult[] }>();
  for (const enrollment of enrollments) {
    const consent = activeConsent(enrollment);
    if (!consent || !matchesMembership(enrollment, classroom, enrollment.studentId)) continue;
    resultsByEnrollment.set(enrollment.id, {
      consentId: consent.id,
      results: await db.listStudentResults(enrollment.studentId),
    });
  }

  // Recheck the entire roster after all result reads. A consent change during
  // any of those reads must also suppress results already fetched for earlier students.
  const currentEnrollments = await db.listClassroomEnrollments(classroom.id);
  const students = [];
  let classScore = 0;
  let totalSharedCompletions = 0;
  for (const current of currentEnrollments) {
    if (!matchesMembership(current, classroom, current.studentId)) continue;
    const fetched = resultsByEnrollment.get(current.id);
    const currentConsent = activeConsent(current);
    const sharedResults = currentConsent && fetched && currentConsent.id === fetched.consentId
      ? fetched.results.filter(result => {
          const context = result.classroomContext;
          return result.sharedWithClassroom === true && result.isPreview === false &&
            result.mode === "student" && result.ownerUserId === current.studentId &&
            context?.classroomId === classroom.id && context.teacherId === teacher.uid &&
            context.enrollmentId === current.id && context.consentId === currentConsent.id;
        })
      : [];
    const sum = sharedResults.reduce((total, result) => total + result.percentage, 0);
    classScore += sum;
    totalSharedCompletions += sharedResults.length;
    students.push({
      studentId: current.id,
      studentName: current.studentName,
      joinedAt: current.joinedAt,
      sharingEnabled: currentConsent !== null,
      completedCount: sharedResults.length,
      averageScore: sharedResults.length ? Math.round(sum / sharedResults.length) : null,
      recentResults: sharedResults.slice(0, 8).map(result => ({
        id: result.id,
        assessmentTitle: result.assessmentTitle,
        subject: result.subject,
        percentage: result.percentage,
        totalMarksAwarded: result.totalMarksAwarded,
        totalMaxMarks: result.totalMaxMarks,
        submittedAt: result.submittedAt,
      })),
    });
  }
  return {
    classroom,
    summary: {
      enrolledCount: students.length,
      sharingStudentsCount: students.filter(student => student.sharingEnabled).length,
      totalSharedCompletions,
      classAverageScore: totalSharedCompletions ? Math.round(classScore / totalSharedCompletions) : null,
    },
    students,
  };
}

export type ClassroomPerformanceOverview = Awaited<ReturnType<typeof getAuthorizedClassroomAnalytics>>;

export async function getLocalSharedPracticeHistory(teacher: UserProfile, query: import("./practice-history").PracticeHistoryQuery) {
  assertClassroomTeacher(teacher);
  const db = getDatabaseAdapter();
  const classroom = await db.getClassroomById(query.classroom);
  if (!classroom || classroom.teacherId !== teacher.uid) {
    throw new AuthError("Shared practice history is unavailable.", 404, "CLASSROOM_SHARING_UNAVAILABLE");
  }
  const member = (await db.listClassroomEnrollments(classroom.id)).find(row => row.id === query.enrollment);
  const consent = member ? activeConsent(member) : null;
  if (!member || !consent || !matchesMembership(member, classroom, member.studentId)) {
    throw new AuthError("Shared practice history is unavailable.", 404, "CLASSROOM_SHARING_UNAVAILABLE");
  }
  const results = (await db.listStudentResults(member.studentId)).filter(result => {
    const context = result.classroomContext;
    return result.ownerUserId === member.studentId && result.sharedWithClassroom === true && result.isPreview === false &&
      result.mode === "student" && context?.classroomId === classroom.id && context.teacherId === teacher.uid &&
      context.enrollmentId === member.id && context.consentId === consent.id;
  }).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || b.id.localeCompare(a.id));
  const [current, owner, room] = await Promise.all([
    db.getEnrollment(classroom.id, member.studentId), db.getUserById(teacher.uid), db.getClassroomById(classroom.id),
  ]);
  if (!current || !room || room.teacherId !== teacher.uid || owner?.role !== "teacher" || !owner.emailVerified ||
      !matchesMembership(current, room, member.studentId) || current.id !== member.id || activeConsent(current)?.id !== consent.id) {
    throw new AuthError("Sharing permissions changed. Refresh the classroom.", 409, "CLASSROOM_CONSENT_CHANGED");
  }
  const start = (query.page - 1) * 10;
  return { page: query.page, hasMore: query.page < 100 && results.length > start + 10,
    results: results.slice(start, start + 10).map(r => ({
      id: r.id, title: r.assessmentTitle, percentage: r.percentage, submittedAt: r.submittedAt,
    })) };
}
