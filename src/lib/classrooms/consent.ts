import { z } from "zod";

export const ClassroomIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);

export const CLASSROOM_CONSENT_POLICY_VERSION = 1;

export const CLASSROOM_SHARING_DESCRIPTION =
  "Your teacher can see your name on the roster. If you allow sharing, the teacher can also see titles, completion dates and scores for assessments you start for this classroom while sharing is on. Private practice stays private. Turning sharing off or leaving removes teacher access to those results. Turning it on again applies only to newly started classroom assessments.";
