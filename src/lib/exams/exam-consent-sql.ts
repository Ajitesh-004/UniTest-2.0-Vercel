import "server-only";
import { CLASSROOM_CONSENT_POLICY_VERSION } from "@/lib/classrooms/consent";
import { EXAM_CONSENT_VERSION, EXAM_RULES_VERSION } from "./student-contracts";

// The same active provenance is required for teacher visibility, student eligibility and embargo blocking.
export const currentRetakeConsent = `
  pc.withdrawn_at IS NULL AND pc.classroom_id = p.classroom_id
  AND e.data->>'id' = pc.enrollment_instance_id
  AND e.data->>'classroomId' = p.classroom_id AND e.data->>'studentId' = p.student_id
  AND e.data->>'teacherId' = a.teacher_id
  AND e.data#>>'{consent,id}' = pc.classroom_consent_id
  AND e.data#>>'{consent,granted}' = 'true'
  AND e.data#>>'{consent,policyVersion}' = '${CLASSROOM_CONSENT_POLICY_VERSION}'
  AND pc.exam_consent_policy_version = ${EXAM_CONSENT_VERSION} AND pc.rules_policy_version = ${EXAM_RULES_VERSION}
`;
