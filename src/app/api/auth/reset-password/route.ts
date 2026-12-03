import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import {
  AuthError,
  completePasswordReset,
  validatePasswordResetToken,
} from "@/lib/auth/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import {
  CsrfValidationError,
  enforceDistributedRateLimit,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";
import { getClientRateKey } from "@/lib/session";

export const runtime = "nodejs";

const TokenSchema = z.object({
  email: z.string().email().max(180),
  token: z.string().min(12).max(200),
});

const ResetSchema = z.union([
  TokenSchema.extend({ action: z.literal("validate") }),
  TokenSchema.extend({ newPassword: z.string().min(8).max(128) }),
]);

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const body = await readValidatedJsonBody(request, 16 * 1024);
    const parsed = ResetSchema.parse(body);
    const checking = "action" in parsed;
    const bucket = checking ? "reset_pw_check" : "reset_pw";
    const rateKey = await getClientRateKey(bucket, request);
    const rate = await enforceDistributedRateLimit(
      `${bucket}:${rateKey}`,
      checking ? 20 : RATE_LIMIT_CONFIG.authPasswordResetPerMinute
    );
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Please wait ${rate.retryAfterSeconds}s before retrying.` },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    if (checking) {
      const valid = await validatePasswordResetToken(parsed);
      return NextResponse.json({ valid }, { headers: { "Cache-Control": "private, no-store" } });
    }

    await completePasswordReset(parsed);
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    if (err instanceof CsrfValidationError || err instanceof PayloadTooLargeError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof SyntaxError || err instanceof ZodError) {
      return NextResponse.json(
        {
          error:
            "This password reset link is invalid or incomplete. Please request a new recovery link.",
        },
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
      { error: "Password reset failed." },
      { status: 500 }
    );
  }
}
