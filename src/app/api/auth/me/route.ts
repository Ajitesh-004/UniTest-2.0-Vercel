import { NextResponse } from "next/server";
import { z, ZodError } from "zod";
import { AUTH_CONFIG } from "@/config";
import {
  AuthError,
  getAuthenticatedSession,
  requireAuthenticatedUser,
  updateSafeUserProfile,
} from "@/lib/auth/service";
import { DatabaseConfigError } from "@/lib/db/adapter";
import { isEmailDeliveryConfigured } from "@/lib/email/service";
import {
  CsrfValidationError,
  PayloadTooLargeError,
  readValidatedJsonBody,
  verifyCsrfOrigin,
} from "@/lib/security";

export const runtime = "nodejs";

export async function GET() {
  try {
    const session = await getAuthenticatedSession();
    return NextResponse.json(
      {
        user: session?.user ?? null,
        authProvider: AUTH_CONFIG.provider,
        emailDeliveryConfigured: isEmailDeliveryConfigured(),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof DatabaseConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json({ user: null }, { status: 200 });
  }
}

const ProfilePatchSchema = z.object({
  fullName: z.string().min(2).max(120).optional(),
  institution: z.string().max(160).optional(),
  academicLevel: z.string().max(100).optional(),
  department: z.string().max(120).optional(),
  specialization: z.string().max(140).optional(),
  shareProgressWithClassrooms: z.boolean().optional(),
});

export async function PATCH(request: Request) {
  try {
    verifyCsrfOrigin(request);
    const currentUser = await requireAuthenticatedUser();
    const body = await readValidatedJsonBody<Record<string, unknown>>(
      request,
      32 * 1024
    );

    // Explicitly block any attempt to mutate role or teacherVerified from client
    if ("role" in body || "teacherVerified" in body || "uid" in body) {
      return NextResponse.json(
        {
          error:
            "Account role and educator verification status cannot be modified directly.",
        },
        { status: 403 }
      );
    }

    const parsed = ProfilePatchSchema.parse(body);
    const updated = await updateSafeUserProfile(currentUser.uid, parsed);
    return NextResponse.json({ user: updated }, { status: 200 });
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
        { error: err.issues[0]?.message || "Invalid profile update." },
        { status: 400 }
      );
    }
    if (err instanceof AuthError || err instanceof DatabaseConfigError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: "Failed to update profile." },
      { status: 500 }
    );
  }
}
