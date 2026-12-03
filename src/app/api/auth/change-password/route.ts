import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { RATE_LIMIT_CONFIG } from "@/config";
import {
  attachAuthSessionCookie,
  AuthError,
  changeAuthenticatedPassword,
  requireAuthenticatedUser,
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

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const user = await requireAuthenticatedUser();
    const rateKey = await getClientRateKey(`change_pw:${user.uid}`, request);
    const rate = await enforceDistributedRateLimit(
      `change_pw:${user.uid}:${rateKey}`,
      RATE_LIMIT_CONFIG.authPasswordResetPerMinute
    );
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Too many attempts. Please wait ${rate.retryAfterSeconds}s.` },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    const body = await readValidatedJsonBody(request, 16 * 1024);
    const parsed = ChangePasswordSchema.parse(body);

    const { sessionCookieValue } = await changeAuthenticatedPassword({
      uid: user.uid,
      currentPassword: parsed.currentPassword,
      newPassword: parsed.newPassword,
    });

    const headers = new Headers();
    attachAuthSessionCookie(headers, sessionCookieValue);

    return NextResponse.json({ ok: true }, { status: 200, headers });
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
        { error: err.issues[0]?.message || "Please check your password fields." },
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
      { error: "Unable to update password." },
      { status: 500 }
    );
  }
}
