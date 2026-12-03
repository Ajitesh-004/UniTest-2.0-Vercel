import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import {
  approveTeacherAccount,
  AuthError,
  requireAuthenticatedUser,
  resendVerificationEmail,
  verifyEmailOwnership,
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

const VerifyBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("verify_code"),
    code: z.string().min(4).max(12),
  }),
  z.object({
    action: z.literal("verify_link"),
    email: z.string().email().max(180),
    token: z.string().min(16).max(200),
  }),
  z.object({
    action: z.literal("resend"),
  }),
  z.object({
    action: z.literal("approve_teacher"),
    approvalCode: z.string().min(3).max(120),
  }),
]);

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const body = await readValidatedJsonBody<Record<string, unknown>>(
      request,
      16 * 1024
    );
    const normalizedBody = body?.action
      ? body
      : { action: "verify_code", code: body?.code };
    const parsed = VerifyBodySchema.parse(normalizedBody);
    const user = parsed.action === "verify_link" ? null : await requireAuthenticatedUser();
    const rateKey = user?.uid ?? await getClientRateKey("auth_verify", request);

    const actionLimit =
      parsed.action === "resend"
        ? RATE_LIMIT_CONFIG.authResendPerMinute
        : parsed.action === "approve_teacher"
        ? RATE_LIMIT_CONFIG.authTeacherApprovalPerMinute
        : RATE_LIMIT_CONFIG.authVerifyPerMinute;

    const rate = await enforceDistributedRateLimit(
      `auth_${parsed.action}:${rateKey}`,
      actionLimit
    );
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: `Too many requests. Please wait ${rate.retryAfterSeconds}s.`,
        },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    // Link verification can complete even if opened in a separate browser/email client
    if (parsed.action === "verify_link") {
      await verifyEmailOwnership({
        email: parsed.email,
        token: parsed.token,
      });
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    if (!user) throw new AuthError("Authentication required.");

    if (parsed.action === "resend") {
      const res = await resendVerificationEmail(user.uid);
      return NextResponse.json(res, { status: 200 });
    }

    if (parsed.action === "approve_teacher") {
      const updatedUser = await approveTeacherAccount({
        uid: user.uid,
        approvalCode: parsed.approvalCode,
      });
      return NextResponse.json({ ok: true, user: updatedUser }, { status: 200 });
    }

    const updatedUser = await verifyEmailOwnership({
      uid: user.uid,
      code: parsed.code,
    });
    return NextResponse.json({ ok: true, user: updatedUser }, { status: 200 });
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
        { error: "Please check your verification input and try again." },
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
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Verification request failed." },
      { status: 500 }
    );
  }
}
