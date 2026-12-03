import "server-only";
import { AssessmentSchema } from "@/lib/schemas";
import { unsealServerPayload } from "@/lib/security";

export function readOwnedGradingVault(
  token: string,
  assessmentId: string,
  ownerUserId: string,
  isPreview: boolean
) {
  const checked = AssessmentSchema.safeParse(unsealServerPayload<unknown>(token));
  if (!checked.success) return null;
  const assessment = checked.data;
  return assessment.id === assessmentId &&
    assessment.ownerUserId === ownerUserId &&
    assessment.mode !== "educator" &&
    Boolean(assessment.isPreview) === isPreview ? assessment : null;
}
