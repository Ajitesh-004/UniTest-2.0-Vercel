import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import {
  attachAuthSessionCookie,
  AuthError,
  registerUserAccount,
} from "@/lib/auth/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { AccountRoleSchema } from "@/lib/schemas";
import { launchPolicyVersion } from "@/lib/launch-policy";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";
import { getClientRateKey } from "@/lib/session";

export const runtime = "nodejs";

const SignupBodySchema = z.object({
  fullName: z.string().min(2).max(120),
  email: z.string().email().max(180),
  password: z.string().min(8).max(128),
  role: AccountRoleSchema,
  adultConfirmed: z.literal(true, { error: "Confirm that you are at least 18 years old." }),
  acceptedPolicyVersion: z.literal(launchPolicyVersion, { error: "Review the current terms and privacy notice." }),
  institution: z.string().max(160).optional(),
  academicLevel: z.string().max(100).optional(),
  department: z.string().max(120).optional(),
  specialization: z.string().max(140).optional(),
});

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const rateKey = await getClientRateKey("signup", request);
    const rate = await enforceDistributedRateLimit(
      `auth_signup:${rateKey}`,
      RATE_LIMIT_CONFIG.authSignupPerMinute
    );
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Too many signup attempts. Please wait ${rate.retryAfterSeconds}s.`,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    const body = await readValidatedJsonBody(request, 64 * 1024);
    const parsed = SignupBodySchema.parse(body);

    const { user, sessionCookieValue, emailDeliveryConfigured, emailSent } =
      await registerUserAccount(parsed);

    const headers = new Headers();
    attachAuthSessionCookie(headers, sessionCookieValue);

    return NextResponse.json(
      {
        user,
        emailDeliveryConfigured,
        emailSent: Boolean(emailSent),
      },
      { status: 201, headers }
    );
  } catch (err) {
    if (err instanceof CsrfValidationError || err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }
    if (err instanceof ZodError) {
      return NextResponse.json(
        { error: err.issues[0]?.message || "Invalid signup details." },
        { status: 400 }
      );
    }
    if (err instanceof AuthError || err instanceof DatabaseConfigError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Signup failed." },
      { status: 500 }
    );
  }
}
