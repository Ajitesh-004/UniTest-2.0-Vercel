import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { AUTH_CONFIG, RATE_LIMIT_CONFIG } from "@/config";
import {
  attachAuthSessionCookie,
  authenticateUserLogin,
  AuthError,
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

const LoginBodySchema = z.object({
  email: z.string().email().max(180),
  password: z.string().min(1).max(128).optional(),
  firebaseIdToken: z.string().optional(),
});

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const rateKey = await getClientRateKey("login", request);
    const rate = await enforceDistributedRateLimit(
      `auth_login:${rateKey}`,
      RATE_LIMIT_CONFIG.authLoginPerMinute
    );
    if (!rate.allowed) {
      return NextResponse.json(
        { error: `Too many sign-in attempts. Please wait ${rate.retryAfterSeconds}s.` },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        }
      );
    }

    const body = await readValidatedJsonBody(request, 32 * 1024);
    const parsed = LoginBodySchema.parse(body);

    const { user, sessionCookieValue } = await authenticateUserLogin(parsed);

    const headers = new Headers();
    attachAuthSessionCookie(headers, sessionCookieValue);

    return NextResponse.json(
      { user, authProvider: AUTH_CONFIG.provider },
      { status: 200, headers }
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
        { error: "Please enter a valid email address and password." },
        { status: 400 }
      );
    }
    if (err instanceof AuthError || err instanceof DatabaseConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: "Sign-in failed." },
      { status: 500 }
    );
  }
}
