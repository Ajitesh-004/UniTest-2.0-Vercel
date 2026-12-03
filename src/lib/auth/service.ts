import "server-only";
import crypto from "node:crypto";
import { cookies } from "next/headers";
import { AUTH_CONFIG } from "@/config";
import {
  generateNumericCode,
  generateOpaqueToken,
  hashPasswordScrypt,
  sha256Hex,
  signSessionCookieValue,
  verifyPasswordScrypt,
  verifySessionCookieValue,
} from "@/lib/auth/crypto";
import { getFirebaseAdminAuth } from "@/lib/auth/firebase-admin";
import { getDatabaseAdapter, type StoredAuthSession } from "@/lib/db/adapter";
import { PostgresUniqueViolationError } from "@/lib/db/postgres-adapter";
import {
  isEmailDeliveryConfigured,
  sendAccountVerificationEmail,
  sendPasswordChangedConfirmationEmail,
  sendPasswordResetEmailMessage,
} from "@/lib/email/service";
import { logger } from "@/lib/logger";
import type { AccountRole, UserProfile } from "@/lib/schemas";
import { createId } from "@/lib/utils";

/**
 * Unified Dual-Mode Authentication, Session & Server-Side RBAC Service.
 *
 * Security Guarantees:
 * - Roles (`student` | `teacher`), `emailVerified`, and `teacherVerified` are ALWAYS loaded from the
 *   server database—never trusted from browser payloads or cookies.
 * - Email ownership verification (`emailVerified`) and Educator authorization (`teacherVerified`)
 *   are strictly separated: verifying an email NEVER grants educator classroom access.
 * - Verification codes, verification link tokens, and password reset tokens are stored ONLY as
 *   SHA-256 hashes, expire strictly, are single-use, enforce brute-force & resend cooldown limits,
 *   and are NEVER returned in API responses or logs.
 */

export class AuthError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  constructor(message: string, statusCode = 401, code = "UNAUTHORIZED") {
    super(message);
    this.name = "AuthError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function timingSafeHexEquals(hexA: string, hexB: string): boolean {
  if (hexA.length !== hexB.length) return false;
  return crypto.timingSafeEqual(Buffer.from(hexA, "utf8"), Buffer.from(hexB, "utf8"));
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < 8) {
    return "Password must be at least 8 characters long.";
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return "Password must include at least one letter and one number.";
  }
  return null;
}

export interface SignupInput {
  fullName: string;
  email: string;
  password?: string;
  firebaseIdToken?: string;
  role: AccountRole;
  teacherApprovalCode?: string;
  institution?: string;
  academicLevel?: string;
  department?: string;
  specialization?: string;
}

export interface AuthSessionResult {
  user: UserProfile;
  sessionCookieValue: string;
  emailDeliveryConfigured: boolean;
  emailSent?: boolean;
}

function buildCookieHeaderString(value: string, maxAgeSeconds: number): string {
  const isProd = process.env.NODE_ENV === "production";
  const parts = [
    `${AUTH_CONFIG.sessionCookieName}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isProd) parts.push("Secure");
  return parts.join("; ");
}

export function attachAuthSessionCookie(
  headers: Headers,
  sessionCookieValue: string
): void {
  headers.append(
    "Set-Cookie",
    buildCookieHeaderString(sessionCookieValue, AUTH_CONFIG.sessionMaxAgeSeconds)
  );
}

export function clearAuthSessionCookie(headers: Headers): void {
  headers.append("Set-Cookie", buildCookieHeaderString("", 0));
}

async function issueServerSession(
  uid: string,
  provider: "server" | "firebase",
  firebaseSessionCookie?: string
): Promise<string> {
  const db = getDatabaseAdapter();
  const sid = createId("sess");
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + AUTH_CONFIG.sessionMaxAgeSeconds;
  const cookie = signSessionCookieValue({ sid, uid, provider, iat: nowSec, exp: expSec });

  await db.saveSession({
    sid,
    uid,
    provider,
    firebaseSessionCookie,
    createdAt: new Date(nowSec * 1000).toISOString(),
    expiresAt: new Date(expSec * 1000).toISOString(),
    revokedAt: null,
  });

  return cookie;
}

function checkTeacherApprovalMatch(candidateCode?: string): boolean {
  const configured = AUTH_CONFIG.teacherApprovalCode;
  const candidate = candidateCode?.trim();
  if (!configured || !candidate) return false;
  return timingSafeHexEquals(sha256Hex(candidate), sha256Hex(configured));
}

export async function registerUserAccount(
  input: SignupInput
): Promise<AuthSessionResult> {
  const db = getDatabaseAdapter();
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();

  if (fullName.length < 2) {
    throw new AuthError("Please enter your full name.", 400, "INVALID_INPUT");
  }

  const existing = await db.getUserByEmail(email);
  if (existing) {
    throw new AuthError(
      "An account with this email address already exists. Please sign in instead.",
      409,
      "EMAIL_EXISTS"
    );
  }

  const now = new Date().toISOString();
  const isTeacher = input.role === "teacher";
  const teacherVerified = isTeacher
    ? checkTeacherApprovalMatch(input.teacherApprovalCode)
    : false;
  const teacherVerificationStatus = isTeacher
    ? teacherVerified
      ? "verified"
      : "pending"
    : "not_applicable";

  // Branch A: Firebase Authentication Provider
  if (AUTH_CONFIG.provider === "firebase") {
    if (!input.firebaseIdToken) {
      throw new AuthError(
        "Firebase ID token is required when AUTH_PROVIDER=firebase.",
        400,
        "MISSING_FIREBASE_TOKEN"
      );
    }
    const adminAuth = await getFirebaseAdminAuth();
    const decoded = await adminAuth.verifyIdToken(input.firebaseIdToken);
    if (!decoded.uid || decoded.email?.toLowerCase() !== email) {
      throw new AuthError("Firebase identity token mismatch.", 401, "INVALID_TOKEN");
    }

    const fbSessionCookie = await adminAuth.createSessionCookie(
      input.firebaseIdToken,
      { expiresIn: AUTH_CONFIG.sessionMaxAgeSeconds * 1000 }
    );

    const profile: UserProfile = {
      uid: decoded.uid,
      email,
      fullName,
      role: input.role,
      emailVerified: Boolean(decoded.email_verified),
      teacherVerified,
      teacherVerificationStatus,
      institution: input.institution?.trim() || "",
      academicLevel: input.academicLevel?.trim() || "",
      department: input.department?.trim() || "",
      specialization: input.specialization?.trim() || "",
      shareProgressWithClassrooms: true,
      createdAt: now,
      updatedAt: now,
    };

    await db.saveUser(profile);
    const cookieVal = await issueServerSession(
      profile.uid,
      "firebase",
      fbSessionCookie
    );
    return {
      user: profile,
      sessionCookieValue: cookieVal,
      emailDeliveryConfigured: true,
    };
  }

  // Branch B: Server Cryptographic Authentication Provider
  if (!input.password) {
    throw new AuthError("Password is required.", 400, "INVALID_PASSWORD");
  }
  const pwErr = validatePasswordStrength(input.password);
  if (pwErr) {
    throw new AuthError(pwErr, 400, "WEAK_PASSWORD");
  }

  const uid = createId("usr");
  const passwordHash = await hashPasswordScrypt(input.password);
  const verificationCode = generateNumericCode(6);
  const verificationToken = generateOpaqueToken(32);
  const expiresAt = new Date(
    Date.now() + AUTH_CONFIG.verificationTtlMinutes * 60 * 1000
  ).toISOString();

  const profile: UserProfile = {
    uid,
    email,
    fullName,
    role: input.role,
    emailVerified: false,
    teacherVerified,
    teacherVerificationStatus,
    institution: input.institution?.trim() || "",
    academicLevel: input.academicLevel?.trim() || "",
    department: input.department?.trim() || "",
    specialization: input.specialization?.trim() || "",
    shareProgressWithClassrooms: true,
    createdAt: now,
    updatedAt: now,
  };

  const sid = createId("sess");
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + AUTH_CONFIG.sessionMaxAgeSeconds;
  const sessionRecord: StoredAuthSession = {
    sid,
    uid,
    provider: "server",
    createdAt: new Date(nowSec * 1000).toISOString(),
    expiresAt: new Date(expSec * 1000).toISOString(),
    revokedAt: null,
  };
  const cookieVal = signSessionCookieValue({ sid, uid, provider: "server", iat: nowSec, exp: expSec });

  try {
    await db.createUserWithCredentialAndSession({
      user: profile,
      credential: {
        uid,
        emailNormalized: email,
        passwordHash,
        verificationCodeHash: sha256Hex(verificationCode),
        verificationTokenHash: sha256Hex(verificationToken),
        verificationCodeExpiresAt: expiresAt,
        verificationAttempts: 0,
        lastVerificationSentAt: now,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        lastResetSentAt: null,
        updatedAt: now,
      },
      session: sessionRecord,
    });
  } catch (err) {
    if (
      err instanceof PostgresUniqueViolationError ||
      (err instanceof Error && err.name === "PostgresUniqueViolationError")
    ) {
      throw new AuthError(
        "An account with this email address already exists. Please sign in instead.",
        409,
        "EMAIL_EXISTS"
      );
    }
    throw err;
  }

  const emailOutcome = await sendAccountVerificationEmail({
    to: email,
    fullName,
    role: input.role,
    code: verificationCode,
    token: verificationToken,
    expiresInMinutes: AUTH_CONFIG.verificationTtlMinutes,
  });

  return {
    user: profile,
    sessionCookieValue: cookieVal,
    emailDeliveryConfigured: emailOutcome.configured,
    emailSent: emailOutcome.sent,
  };
}

export async function authenticateUserLogin(params: {
  email: string;
  password?: string;
  firebaseIdToken?: string;
}): Promise<AuthSessionResult> {
  const db = getDatabaseAdapter();
  const email = params.email.trim().toLowerCase();

  if (AUTH_CONFIG.provider === "firebase") {
    if (!params.firebaseIdToken) {
      throw new AuthError(
        "Firebase ID token is required to sign in.",
        400,
        "MISSING_FIREBASE_TOKEN"
      );
    }
    const adminAuth = await getFirebaseAdminAuth();
    const decoded = await adminAuth.verifyIdToken(params.firebaseIdToken);
    const user = await db.getUserById(decoded.uid);
    if (!user) {
      throw new AuthError(
        "No UniTest profile found for this account. Please complete signup first.",
        404,
        "PROFILE_NOT_FOUND"
      );
    }
    if (decoded.email_verified && !user.emailVerified) {
      user.emailVerified = true;
      user.updatedAt = new Date().toISOString();
      await db.saveUser(user);
    }
    const fbCookie = await adminAuth.createSessionCookie(params.firebaseIdToken, {
      expiresIn: AUTH_CONFIG.sessionMaxAgeSeconds * 1000,
    });
    const cookieVal = await issueServerSession(user.uid, "firebase", fbCookie);
    return {
      user,
      sessionCookieValue: cookieVal,
      emailDeliveryConfigured: true,
    };
  }

  // Server cryptographic auth
  const cred = await db.getCredentialByEmail(email);
  if (!cred || !params.password) {
    throw new AuthError(
      "Invalid email address or password.",
      401,
      "INVALID_CREDENTIALS"
    );
  }

  const [valid, user] = await Promise.all([
    verifyPasswordScrypt(params.password, cred.passwordHash),
    db.getUserById(cred.uid),
  ]);

  if (!valid) {
    throw new AuthError(
      "Invalid email address or password.",
      401,
      "INVALID_CREDENTIALS"
    );
  }

  if (!user) {
    throw new AuthError("Account record unavailable.", 404, "USER_NOT_FOUND");
  }

  const cookieVal = await issueServerSession(user.uid, "server");
  return {
    user,
    sessionCookieValue: cookieVal,
    emailDeliveryConfigured: isEmailDeliveryConfigured(),
  };
}

/**
 * Resolves the authenticated user from a raw session cookie value (or Next.js request cookies).
 * Verifies HMAC signature, expiration, server session revocation, and authoritative DB user record.
 */
export async function resolveUserFromCookieValue(
  rawCookieValue?: string | null
): Promise<{ user: UserProfile; sid: string } | null> {
  if (!rawCookieValue) return null;
  const claims = verifySessionCookieValue(rawCookieValue);
  if (!claims) return null;

  const db = getDatabaseAdapter();
  const [session, user] = await Promise.all([
    db.getSession(claims.sid),
    db.getUserById(claims.uid),
  ]);

  if (!session || session.revokedAt || !user ||
      session.uid !== claims.uid || session.provider !== claims.provider) return null;
  if (new Date(session.expiresAt).getTime() <= Date.now()) return null;

  if (session.provider === "firebase" && session.firebaseSessionCookie) {
    try {
      const adminAuth = await getFirebaseAdminAuth();
      await adminAuth.verifySessionCookie(session.firebaseSessionCookie, true);
    } catch {
      return null;
    }
  }

  return { user, sid: claims.sid };
}

export async function getAuthenticatedSession(): Promise<{
  user: UserProfile;
  sid: string;
} | null> {
  const cookieStore = await cookies();
  const val = cookieStore.get(AUTH_CONFIG.sessionCookieName)?.value;
  return resolveUserFromCookieValue(val);
}

export async function requireAuthenticatedUser(
  allowedRoles?: AccountRole[]
): Promise<UserProfile> {
  const session = await getAuthenticatedSession();
  if (!session) {
    throw new AuthError(
      "Authentication required. Please sign in to continue.",
      401,
      "UNAUTHENTICATED"
    );
  }

  if (allowedRoles && !allowedRoles.includes(session.user.role)) {
    throw new AuthError(
      `Access denied. This resource requires a ${allowedRoles.join(" or ")} account.`,
      403,
      "FORBIDDEN_ROLE"
    );
  }

  return session.user;
}

export async function requireVerifiedUser(
  allowedRoles?: AccountRole[]
): Promise<UserProfile> {
  const user = await requireAuthenticatedUser(allowedRoles);
  if (!user.emailVerified) {
    throw new AuthError(
      "Please verify your email address in Account Profile before using AI generation, evaluation, or tutoring features.",
      403,
      "EMAIL_VERIFICATION_REQUIRED"
    );
  }
  return user;
}

export async function requireVerifiedTeacher(): Promise<UserProfile> {
  const user = await requireAuthenticatedUser(["teacher"]);
  if (!user.teacherVerified) {
    throw new AuthError(
      "Educator authorization is required before managing classrooms or viewing enrolled student records.",
      403,
      "TEACHER_VERIFICATION_REQUIRED"
    );
  }
  return user;
}

export async function logoutCurrentSession(): Promise<void> {
  const cookieStore = await cookies();
  const val = cookieStore.get(AUTH_CONFIG.sessionCookieName)?.value;
  if (!val) return;
  const claims = verifySessionCookieValue(val);
  if (!claims) return;

  const db = getDatabaseAdapter();
  await db.revokeSession(claims.sid);
}

/**
 * Verifies email address ownership via a 6-digit single-use code OR a single-use link token.
 *
 * Security Separation:
 * This function ONLY marks `emailVerified = true`. For Teacher accounts, it NEVER grants
 * `teacherVerified = true`; educator classroom authorization requires separate institutional approval.
 */
export async function verifyEmailOwnership(params: {
  uid?: string;
  email?: string;
  code?: string;
  token?: string;
}): Promise<UserProfile> {
  const db = getDatabaseAdapter();
  const candidateCode = params.code?.trim();
  const candidateToken = params.token?.trim();

  const res = await db.consumeEmailVerificationAtomic({
    uid: params.uid,
    email: params.email,
    codeHash: candidateCode ? sha256Hex(candidateCode) : undefined,
    tokenHash: candidateToken ? sha256Hex(candidateToken) : undefined,
    maxAttempts: AUTH_CONFIG.verificationMaxAttempts,
  });

  if (res.outcome === "verified" || res.outcome === "already_verified") {
    return res.user;
  }

  if (res.outcome === "not_found") {
    throw new AuthError(
      "Invalid or expired verification request.",
      400,
      "INVALID_VERIFICATION"
    );
  }

  if (res.outcome === "expired") {
    throw new AuthError(
      "Your verification code or link has expired. Please request a new verification email.",
      400,
      "VERIFICATION_EXPIRED"
    );
  }

  if (res.outcome === "locked") {
    throw new AuthError(
      res.exhaustedNow
        ? "Too many invalid attempts. Your verification code has been invalidated—please request a new one."
        : "Too many incorrect attempts. Please request a new verification email.",
      429,
      "VERIFICATION_LOCKED"
    );
  }

  throw new AuthError(
    "Invalid verification code or link. Please check your email and try again.",
    400,
    "INVALID_VERIFICATION_CODE"
  );
}

/**
 * Authorizes a Teacher account using the configured institutional educator approval code.
 * Strictly separate from email ownership verification.
 */
export async function approveTeacherAccount(params: {
  uid: string;
  approvalCode: string;
}): Promise<UserProfile> {
  const db = getDatabaseAdapter();
  const user = await db.getUserById(params.uid);
  if (!user) {
    throw new AuthError("User account not found.", 404, "USER_NOT_FOUND");
  }
  if (user.role !== "teacher") {
    throw new AuthError(
      "Educator authorization applies only to Teacher accounts.",
      403,
      "FORBIDDEN_ROLE"
    );
  }
  if (user.teacherVerified) {
    return user;
  }

  if (!AUTH_CONFIG.teacherApprovalCode) {
    throw new AuthError(
      "Institutional educator approval code is not configured on this server. Contact your administrator.",
      403,
      "APPROVAL_NOT_CONFIGURED"
    );
  }

  if (!checkTeacherApprovalMatch(params.approvalCode)) {
    throw new AuthError(
      "Invalid institutional educator approval code.",
      403,
      "INVALID_APPROVAL_CODE"
    );
  }

  const updated: UserProfile = {
    ...user,
    teacherVerified: true,
    teacherVerificationStatus: "verified",
    updatedAt: new Date().toISOString(),
  };

  await db.saveUser(updated);
  return updated;
}

export async function resendVerificationEmail(uid: string): Promise<{
  ok: true;
  cooldownSeconds: number;
  emailDeliveryConfigured: boolean;
  emailSent: boolean;
}> {
  const db = getDatabaseAdapter();
  const freshCode = generateNumericCode(6);
  const freshToken = generateOpaqueToken(32);
  const expiresAt = new Date(
    Date.now() + AUTH_CONFIG.verificationTtlMinutes * 60 * 1000
  ).toISOString();

  const res = await db.issueResendVerificationAtomic({
    uid,
    cooldownSeconds: AUTH_CONFIG.resendCooldownSeconds,
    codeHash: sha256Hex(freshCode),
    tokenHash: sha256Hex(freshToken),
    expiresAt,
  });

  if (res.outcome === "not_found") {
    throw new AuthError("User account not found.", 404, "USER_NOT_FOUND");
  }

  if (res.outcome === "already_verified") {
    return {
      ok: true,
      cooldownSeconds: 0,
      emailDeliveryConfigured: isEmailDeliveryConfigured(),
      emailSent: true,
    };
  }

  if (res.outcome === "cooldown") {
    throw new AuthError(
      `Please wait ${res.retryAfterSeconds}s before requesting another verification email.`,
      429,
      "COOLDOWN_ACTIVE"
    );
  }

  const emailOutcome = await sendAccountVerificationEmail({
    to: res.user.email,
    fullName: res.user.fullName,
    role: res.user.role,
    code: freshCode,
    token: freshToken,
    expiresInMinutes: AUTH_CONFIG.verificationTtlMinutes,
  });

  if (emailOutcome.configured && !emailOutcome.sent) {
    if (!emailOutcome.mayHaveDelivered) {
      await db.clearFailedCredentialEmail({ uid, type: "verification", tokenHash: sha256Hex(freshToken) })
        .catch(() => logger.error("auth.verification.email_cleanup_failed", { status: "error" }));
    }
    throw new AuthError(
      "Unable to deliver verification email right now. Please try again in a moment.",
      502,
      "EMAIL_DELIVERY_FAILED"
    );
  }

  return {
    ok: true,
    cooldownSeconds: AUTH_CONFIG.resendCooldownSeconds,
    emailDeliveryConfigured: emailOutcome.configured,
    emailSent: emailOutcome.sent,
  };
}

export async function initiatePasswordReset(email: string): Promise<{
  ok: true;
  cooldownSeconds: number;
  emailDeliveryConfigured: boolean;
}> {
  const db = getDatabaseAdapter();
  const normalizedEmail = email.trim().toLowerCase();
  const rawToken = generateOpaqueToken(32);
  const expiresAt = new Date(
    Date.now() + AUTH_CONFIG.resetTokenTtlMinutes * 60 * 1000
  ).toISOString();

  const defaultResult = {
    ok: true as const,
    cooldownSeconds: AUTH_CONFIG.resendCooldownSeconds,
    emailDeliveryConfigured: isEmailDeliveryConfigured(),
  };

  // Atomic row-locked issuance prevents concurrent duplicate reset tokens
  const res = await db.issuePasswordResetAtomic({
    email: normalizedEmail,
    cooldownSeconds: AUTH_CONFIG.resendCooldownSeconds,
    resetTokenHash: sha256Hex(rawToken),
    expiresAt,
  });

  // Always return generic confirmation so attackers cannot enumerate registered accounts
  if (res.outcome !== "issued") {
    return defaultResult;
  }

  const emailOutcome = await sendPasswordResetEmailMessage({
    to: res.user.email,
    fullName: res.user.fullName,
    token: rawToken,
    expiresInMinutes: AUTH_CONFIG.resetTokenTtlMinutes,
  });

  if (emailOutcome.configured && !emailOutcome.sent) {
    // Keep the token valid when the SMTP server may have accepted the message.
    logger.error("auth.password_reset.email_delivery_failed", {
      status: "error",
      metadata: {
        provider: emailOutcome.provider,
      },
    });
    if (!emailOutcome.mayHaveDelivered) {
      await db.clearFailedCredentialEmail({ uid: res.user.uid, type: "reset", tokenHash: sha256Hex(rawToken) })
        .catch(() => logger.error("auth.password_reset.email_cleanup_failed", { status: "error" }));
    }
    return defaultResult;
  }

  return {
    ok: true,
    cooldownSeconds: AUTH_CONFIG.resendCooldownSeconds,
    emailDeliveryConfigured: emailOutcome.configured,
  };
}

export async function validatePasswordResetToken(params: {
  email: string;
  token: string;
}): Promise<boolean> {
  const email = params.email.trim().toLowerCase();
  const token = params.token.trim();
  if (!email || !token) return false;

  const db = getDatabaseAdapter();
  const cred = await db.getCredentialByEmail(email);
  if (
    !cred ||
    !cred.resetTokenHash ||
    !cred.resetTokenExpiresAt ||
    new Date(cred.resetTokenExpiresAt).getTime() <= Date.now()
  ) {
    return false;
  }

  return timingSafeHexEquals(sha256Hex(token), cred.resetTokenHash);
}

export async function completePasswordReset(params: {
  email: string;
  token: string;
  newPassword: string;
}): Promise<void> {
  const pwErr = validatePasswordStrength(params.newPassword);
  if (pwErr) {
    throw new AuthError(pwErr, 400, "WEAK_PASSWORD");
  }

  const db = getDatabaseAdapter();
  const normalizedEmail = params.email.trim().toLowerCase();
  const nextHash = await hashPasswordScrypt(params.newPassword);

  const consumed = await db.consumePasswordResetAtomic({
    email: normalizedEmail,
    tokenHash: sha256Hex(params.token.trim()),
    newPasswordHash: nextHash,
  });

  if (consumed.outcome !== "reset") {
    throw new AuthError(
      "This password reset link is invalid, expired, or has already been used.",
      400,
      "INVALID_RESET_TOKEN"
    );
  }

  await sendPasswordChangedConfirmationEmail({
    to: consumed.user.email,
    fullName: consumed.user.fullName,
  });
}

export async function changeAuthenticatedPassword(params: {
  uid: string;
  currentPassword: string;
  newPassword: string;
}): Promise<{ sessionCookieValue: string }> {
  const pwErr = validatePasswordStrength(params.newPassword);
  if (pwErr) {
    throw new AuthError(pwErr, 400, "WEAK_PASSWORD");
  }
  if (params.currentPassword === params.newPassword) {
    throw new AuthError(
      "New password must be different from your current password.",
      400,
      "SAME_PASSWORD"
    );
  }

  const db = getDatabaseAdapter();
  const [user, cred] = await Promise.all([
    db.getUserById(params.uid),
    db.getCredentialByUid(params.uid),
  ]);

  if (!user || !cred) {
    throw new AuthError(
      "Password management is handled by your external sign-in provider.",
      400,
      "UNSUPPORTED_PROVIDER"
    );
  }

  const currentMatches = await verifyPasswordScrypt(
    params.currentPassword,
    cred.passwordHash
  );
  if (!currentMatches) {
    throw new AuthError(
      "Your current password is incorrect.",
      401,
      "INVALID_CURRENT_PASSWORD"
    );
  }

  const nextHash = await hashPasswordScrypt(params.newPassword);
  const sid = createId("sess");
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + AUTH_CONFIG.sessionMaxAgeSeconds;
  const newSession: StoredAuthSession = {
    sid,
    uid: user.uid,
    provider: "server",
    createdAt: new Date(nowSec * 1000).toISOString(),
    expiresAt: new Date(expSec * 1000).toISOString(),
    revokedAt: null,
  };

  await db.rotatePasswordAndRevokeSessionsAtomic({
    uid: user.uid,
    newPasswordHash: nextHash,
    newSession,
  });

  const rotatedCookie = signSessionCookieValue({
    sid,
    uid: user.uid,
    provider: "server",
    iat: nowSec,
    exp: expSec,
  });

  await sendPasswordChangedConfirmationEmail({
    to: user.email,
    fullName: user.fullName,
  });

  return { sessionCookieValue: rotatedCookie };
}

/**
 * Updates user profile metadata while strictly preventing role or verification self-escalation!
 */
export async function updateSafeUserProfile(
  uid: string,
  updates: {
    fullName?: string;
    institution?: string;
    academicLevel?: string;
    department?: string;
    specialization?: string;
    shareProgressWithClassrooms?: boolean;
  }
): Promise<UserProfile> {
  const db = getDatabaseAdapter();
  const existing = await db.getUserById(uid);
  if (!existing) {
    throw new AuthError("User not found.", 404, "USER_NOT_FOUND");
  }

  const updated: UserProfile = {
    ...existing,
    // role, uid, email, emailVerified, teacherVerified are immutable here!
    fullName: updates.fullName?.trim() || existing.fullName,
    institution:
      updates.institution !== undefined
        ? updates.institution.trim()
        : existing.institution,
    academicLevel:
      updates.academicLevel !== undefined
        ? updates.academicLevel.trim()
        : existing.academicLevel,
    department:
      updates.department !== undefined
        ? updates.department.trim()
        : existing.department,
    specialization:
      updates.specialization !== undefined
        ? updates.specialization.trim()
        : existing.specialization,
    shareProgressWithClassrooms:
      updates.shareProgressWithClassrooms !== undefined
        ? updates.shareProgressWithClassrooms
        : existing.shareProgressWithClassrooms,
    updatedAt: new Date().toISOString(),
  };

  await db.saveUser(updated);
  return updated;
}
