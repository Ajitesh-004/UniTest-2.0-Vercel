import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { AUTH_CONFIG, RATE_LIMIT_CONFIG } from "@/config";
import { AuthError, initiatePasswordReset } from "@/lib/auth/service";
import { sha256Hex } from "@/lib/auth/crypto";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { isEmailDeliveryConfigured } from "@/lib/email/service";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";
import { getClientRateKey } from "@/lib/session";

export const runtime = "nodejs";

const ForgotSchema = z.object({
  email: z.string().email().max(180),
});

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const rateKey = await getClientRateKey("forgot_pw", request);
    const rate = await enforceDistributedRateLimit(
      `forgot_pw:${rateKey}`,
      RATE_LIMIT_CONFIG.authPasswordResetPerMinute
    );
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Please wait ${rate.retryAfterSeconds}s before requesting another reset.` },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    const body = await readValidatedJsonBody(request, 16 * 1024);
    const parsed = ForgotSchema.parse(body);

    const email = parsed.email.trim().toLowerCase();
    const mailboxRate = await enforceDistributedRateLimit(
      `forgot_pw_email:${sha256Hex(email)}`,
      RATE_LIMIT_CONFIG.authPasswordResetPerMinute
    );
    if (!mailboxRate.allowed) {
      return NextResponse.json({
        ok: true,
        cooldownSeconds: AUTH_CONFIG.resendCooldownSeconds,
        emailDeliveryConfigured: isEmailDeliveryConfigured(),
      });
    }
    const res = await initiatePasswordReset(email);
    return NextResponse.json(res, { status: 200 });
  } catch (err) {
    if (err instanceof CsrfValidationError || err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof SyntaxError || err instanceof ZodError) {
      return NextResponse.json(
        { error: "Please enter a valid email address." },
        { status: 400 }
      );
    }
    if (err instanceof AuthError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof DatabaseConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: "Unable to process password reset request." },
      { status: 500 }
    );
  }
}
