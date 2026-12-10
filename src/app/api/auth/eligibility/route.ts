import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireVerifiedUser } from "@/lib/auth/service";
import { DatabaseConfigError, getDatabaseAdapter } from "@/lib/db/adapter";
import { launchPolicyVersion } from "@/lib/launch-policy";
import { CsrfValidationError, enforceDistributedRateLimit, PayloadTooLargeError, readValidatedJsonBody, verifyCsrfOrigin } from "@/lib/security";

export const runtime = "nodejs";

const acknowledgment = z.strictObject({
  adultConfirmed: z.literal(true),
  acceptedPolicyVersion: z.literal(launchPolicyVersion),
});

function reply(body: object, status: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const user = await requireVerifiedUser();
    const parsed = acknowledgment.safeParse(await readValidatedJsonBody(request, 1024));
    if (!parsed.success) return reply({ error: "Confirm adult eligibility and acknowledge the current policies." }, 400);
    const rate = await enforceDistributedRateLimit(`auth_eligibility:${user.uid}`, 8);
    if (!rate.allowed) return reply({ error: "Please wait before trying again." }, 429);
    const updated = await getDatabaseAdapter().recordLaunchEligibility(user.uid, parsed.data.acceptedPolicyVersion);
    return updated ? reply({ launchEligibility: updated.launchEligibility }, 200) :
      reply({ error: "A verified account is required." }, 403);
  } catch (error) {
    if (error instanceof AuthError || error instanceof CsrfValidationError || error instanceof PayloadTooLargeError || error instanceof DatabaseConfigError) {
      return reply({ error: error.message }, error.statusCode);
    }
    if (error instanceof SyntaxError) return reply({ error: "Invalid JSON payload." }, 400);
    return reply({ error: "Could not save your acknowledgment." }, 500);
  }
}
