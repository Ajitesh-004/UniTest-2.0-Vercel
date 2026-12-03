import { NextResponse } from "next/server";
import {
  clearAuthSessionCookie,
  logoutCurrentSession,
} from "@/lib/auth/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { CsrfValidationError, verifyCsrfOrigin } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    verifyCsrfOrigin(request);
    await logoutCurrentSession();
    const headers = new Headers();
    clearAuthSessionCookie(headers);
    return NextResponse.json({ ok: true }, { status: 200, headers });
  } catch (err) {
    if (err instanceof CsrfValidationError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode }
      );
    }
    if (err instanceof DatabaseConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json({ error: "Sign-out failed." }, { status: 500 });
  }
}
