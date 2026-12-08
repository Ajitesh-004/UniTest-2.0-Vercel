import { NextResponse } from "next/server";
import {
  clearAuthSessionCookie,
  logoutCurrentSession,
} from "@/lib/auth/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { logger } from "@/lib/logger";
import { CsrfValidationError, verifyCsrfOrigin } from "@/lib/security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  try {
    verifyCsrfOrigin(request);
    await logoutCurrentSession();
    clearAuthSessionCookie(headers);
    return NextResponse.json({ ok: true }, { status: 200, headers });
  } catch (err) {
    if (err instanceof CsrfValidationError) {
      logger.warn("auth.logout_rejected", { status: "error", metadata: { category: "origin", httpStatus: err.statusCode } });
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers }
      );
    }
    if (err instanceof DatabaseConfigError) {
      logger.warn("auth.logout_rejected", { status: "error", metadata: { category: "database", httpStatus: err.statusCode } });
      return NextResponse.json({ error: err.message }, { status: err.statusCode, headers });
    }
    logger.error("auth.logout_rejected", { status: "error", metadata: { category: "unexpected", httpStatus: 500 } });
    return NextResponse.json({ error: "Sign-out failed." }, { status: 500, headers });
  }
}
