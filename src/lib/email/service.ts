import "server-only";
import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { APP_CONFIG, EMAIL_CONFIG } from "@/config";
import { AppOriginConfigError, getApplicationOrigin } from "@/lib/app-origin";
import { logger } from "@/lib/logger";
import type { AccountRole } from "@/lib/schemas";

/**
 * Configurable Server-Side Transactional Email Service.
 *
 * Security Guarantees:
 * - Supports both standard SMTP (`nodemailer`) and Resend HTTPS API via environment variables.
 * - NEVER logs verification codes, password reset tokens, or SMTP/API credentials.
 * - Waits for the mail transport result before the authentication request completes.
 */

export interface EmailDeliveryOutcome {
  sent: boolean;
  configured: boolean;
  provider: "smtp" | "resend" | "none";
  error?: string;
  mayHaveDelivered?: boolean;
}

export interface CapturedTestEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  category: "verification" | "password_reset" | "password_changed";
  sentAt: string;
}

let cachedSmtpTransporter: Transporter | null = null;
let cachedSmtpKey: string | null = null;
let cachedSmtpPassword: string | undefined;

// Strictly isolated in-memory capture used ONLY when explicitly enabled inside Vitest unit tests
let testCaptureEnabled = false;
let testSimulateFailure = false;
let capturedTestEmails: CapturedTestEmail[] = [];

export function enableTestEmailCapture(): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Test email capture is restricted to NODE_ENV=test.");
  }
  testCaptureEnabled = true;
  testSimulateFailure = false;
  capturedTestEmails = [];
}

export function setTestEmailFailureSimulation(shouldFail: boolean): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("Test email simulation is restricted to NODE_ENV=test.");
  }
  testSimulateFailure = shouldFail;
}

export function getCapturedTestEmails(): CapturedTestEmail[] {
  return [...capturedTestEmails];
}

export function disableTestEmailCapture(): void {
  testCaptureEnabled = false;
  testSimulateFailure = false;
  capturedTestEmails = [];
}

export function isEmailDeliveryConfigured(): boolean {
  if (testCaptureEnabled && process.env.NODE_ENV === "test") {
    return true;
  }
  return EMAIL_CONFIG.provider !== "none";
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function emailOrigin(): string | null {
  try {
    return getApplicationOrigin();
  } catch (err) {
    if (!(err instanceof AppOriginConfigError)) throw err;
    logger.error("email.origin_unconfigured", { status: "error" });
    return null;
  }
}

const unusableOrigin = (): EmailDeliveryOutcome => ({
  sent: false,
  configured: EMAIL_CONFIG.provider !== "none",
  provider: EMAIL_CONFIG.provider,
  error: "The application email link origin is unavailable.",
});

function resolveSafeEhloHostname(): string | undefined {
  const explicit = process.env.SMTP_EHLO_NAME?.trim();
  if (explicit) return explicit;

  try {
    const hostname = new URL(getApplicationOrigin()).hostname;
    const isIpLiteral =
      /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":");
    if (
      hostname &&
      hostname !== "localhost" &&
      !hostname.endsWith(".localhost") &&
      !hostname.endsWith(".local") &&
      hostname.includes(".") &&
      !isIpLiteral
    ) {
      return hostname;
    }
  } catch {
    // Ignore malformed URL and fall back to Nodemailer default
  }
  return undefined;
}

function getSmtpTransporter(): Transporter {
  const { host, port, secure, user, pass } = EMAIL_CONFIG.smtp;
  const ehloName = resolveSafeEhloHostname();
  const key = `${host}:${port}:${secure}:${user}:${ehloName ?? "default"}`;
  if (!cachedSmtpTransporter || cachedSmtpKey !== key || cachedSmtpPassword !== pass) {
    cachedSmtpTransporter = nodemailer.createTransport({
      ...(ehloName ? { name: ehloName } : {}),
      host,
      port,
      secure,
      requireTLS: !secure,
      tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
      pool: false,
      auth: {
        user,
        pass,
      },
      connectionTimeout: 8000,
      greetingTimeout: 5000,
      socketTimeout: 8000,
    });
    cachedSmtpKey = key;
    cachedSmtpPassword = pass;
  }
  return cachedSmtpTransporter;
}

async function sendTransactionalEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  category: "verification" | "password_reset" | "password_changed";
}): Promise<EmailDeliveryOutcome> {
  if (testCaptureEnabled && process.env.NODE_ENV === "test") {
    if (testSimulateFailure) {
      return {
        sent: false,
        configured: true,
        provider: "smtp",
        error: "Simulated transactional email transport failure.",
      };
    }
    capturedTestEmails.push({
      ...params,
      sentAt: new Date().toISOString(),
    });
    return { sent: true, configured: true, provider: "smtp" };
  }

  const provider = EMAIL_CONFIG.provider;
  if (provider === "none") {
    logger.warn("email.provider_unconfigured", {
      status: "error",
      metadata: {
        category: params.category,
        hint: "Configure SMTP_HOST/SMTP_USER/SMTP_PASS or RESEND_API_KEY in .env.local",
      },
    });
    return { sent: false, configured: false, provider: "none" };
  }

  try {
    if (provider === "resend") {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${EMAIL_CONFIG.resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: EMAIL_CONFIG.fromAddress,
          to: [params.to],
          subject: params.subject,
          text: params.text,
          html: params.html,
        }),
        signal: AbortSignal.timeout(8500),
      });

      if (!res.ok) {
        logger.error("email.resend_failed", {
          status: "error",
          metadata: {
            category: params.category,
            statusCode: res.status,
          },
        });
        return {
          sent: false,
          configured: true,
          provider: "resend",
          error: `Email service returned HTTP ${res.status}.`,
        };
      }

      logger.info("email.sent", {
        status: "success",
        metadata: {
          category: params.category,
          provider: "resend",
        },
      });
      return { sent: true, configured: true, provider: "resend" };
    }

    const transporter = getSmtpTransporter();
    const info = await transporter.sendMail({
      from: EMAIL_CONFIG.fromAddress,
      replyTo: EMAIL_CONFIG.smtp.user || undefined,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });

    const acceptedCount = Array.isArray(info.accepted) ? info.accepted.length : 0;
    const rejectedCount = Array.isArray(info.rejected) ? info.rejected.length : 0;

    if (acceptedCount === 0 || rejectedCount > 0) {
      logger.error("email.smtp_rejected_recipient", {
        status: "error",
        metadata: {
          category: params.category,
          provider: "smtp",
          acceptedCount,
          rejectedCount,
        },
      });
      return {
        sent: false,
        configured: true,
        provider: "smtp",
        error: "SMTP server rejected the recipient address.",
      };
    }

    logger.info("email.sent", {
      status: "success",
      metadata: {
        category: params.category,
        provider: "smtp",
        acceptedCount,
      },
    });
    return { sent: true, configured: true, provider: "smtp" };
  } catch (err) {
    const smtpCode = typeof err === "object" && err !== null && "code" in err ? err.code : null;
    const failedBeforeDelivery = smtpCode === "EAUTH" || smtpCode === "EDNS" || smtpCode === "ETLS";
    logger.error("email.delivery_error", {
      status: "error",
      metadata: {
        category: params.category,
        provider,
        failure: smtpCode === "ETIMEDOUT" ? "timeout" : "transport",
      },
    });
    return {
      sent: false,
      configured: true,
      provider,
      error: "Transactional email delivery failed.",
      mayHaveDelivered: provider === "resend" || !failedBeforeDelivery,
    };
  }
}

function buildEmailBrandHeaderHtml(baseUrl: string, isHttpsOrigin: boolean): string {
  const safeBase = escapeHtml(baseUrl);
  const iconHtml = isHttpsOrigin
    ? `<img src="${safeBase}/brand/unitest-icon-96.png" alt="${escapeHtml(
        APP_CONFIG.name
      )}" width="30" height="30" style="display:inline-block;vertical-align:middle;border:0;border-radius:7px;margin-right:10px;" />`
    : "";

  return `
    <div style="margin:0 0 18px;padding:0 0 14px;border-bottom:1px solid #e2e8f0;">
      <div style="display:inline-block;vertical-align:middle;">
        ${iconHtml}<span style="display:inline-block;vertical-align:middle;font-size:17px;font-weight:700;color:#1e1b4b;letter-spacing:-0.01em;">${escapeHtml(
          APP_CONFIG.name
        )}</span>
      </div>
      <div style="margin:4px 0 0;font-size:11px;color:#64748b;">${escapeHtml(
        APP_CONFIG.tagline
      )}</div>
    </div>`;
}

export async function sendAccountVerificationEmail(params: {
  to: string;
  fullName: string;
  role: AccountRole;
  code: string;
  token: string;
  expiresInMinutes: number;
}): Promise<EmailDeliveryOutcome> {
  const baseUrl = emailOrigin();
  if (!baseUrl) return unusableOrigin();
  const isHttpsOrigin = baseUrl.toLowerCase().startsWith("https://");
  const verifyUrl = `${baseUrl}/verify-email?email=${encodeURIComponent(
    params.to
  )}&token=${encodeURIComponent(params.token)}`;
  const safeUrl = escapeHtml(verifyUrl);
  const safeName = escapeHtml(params.fullName);
  const roleLabel = params.role === "teacher" ? "Teacher" : "Student";
  const teacherNoteText =
    params.role === "teacher"
      ? "\nNote: Verifying your email confirms address ownership. Educator classroom authorization is managed separately through institutional approval."
      : "";
  const teacherNoteHtml =
    params.role === "teacher"
      ? `<p style="margin:14px 0 0;font-size:12px;color:#475569;">Note: Verifying your email confirms address ownership. Educator classroom authorization is managed separately through institutional approval.</p>`
      : "";

  const subject = `${APP_CONFIG.name} verification code: ${params.code}`;
  const text = [
    `Hello ${params.fullName},`,
    "",
    `Please confirm the email address for your ${APP_CONFIG.name} ${roleLabel} account.`,
    `Enter this 6-digit verification code in Account Profile within ${params.expiresInMinutes} minutes:`,
    "",
    `Verification Code: ${params.code}`,
    "",
    `Or open this single-use verification link in your browser:`,
    verifyUrl,
    teacherNoteText,
    "",
    "If you did not request this verification email, you can safely ignore this message.",
    "",
    `— ${APP_CONFIG.name} · ${APP_CONFIG.tagline}`,
  ]
    .filter(Boolean)
    .join("\n");

  const linkBlockHtml = isHttpsOrigin
    ? `
      <p style="margin:18px 0 10px;">
        <a href="${verifyUrl}" style="display:inline-block;padding:10px 20px;border-radius:8px;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;">Verify Email Address</a>
      </p>
      <p style="margin:0 0 14px;font-size:12px;color:#475569;word-break:break-all;">
        Direct link: <a href="${verifyUrl}" style="color:#4f46e5;">${safeUrl}</a>
      </p>`
    : `
      <p style="margin:16px 0 6px;font-size:13px;color:#334155;">
        Or copy and open this verification URL in your local browser:
      </p>
      <div style="margin:0 0 14px;padding:10px 12px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#0f172a;word-break:break-all;">
        ${safeUrl}
      </div>`;

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:540px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;color:#0f172a;background:#ffffff;">
      ${buildEmailBrandHeaderHtml(baseUrl, isHttpsOrigin)}
      <h2 style="margin:0 0 12px;font-size:19px;color:#0f172a;">Confirm your ${APP_CONFIG.name} email address</h2>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">
        Hello ${safeName}, enter the 6-digit verification code below in your ${APP_CONFIG.name} <strong>${roleLabel}</strong> Account Profile:
      </p>
      <div style="margin:18px 0;padding:14px;border-radius:10px;background:#f8fafc;border:1px solid #cbd5e1;text-align:center;">
        <div style="font-size:12px;color:#475569;">6-Digit Verification Code</div>
        <div style="margin-top:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:26px;font-weight:700;letter-spacing:0.18em;color:#4f46e5;">${escapeHtml(
          params.code
        )}</div>
      </div>
      ${linkBlockHtml}
      <p style="margin:14px 0 0;font-size:12px;color:#64748b;line-height:1.5;">
        This code expires in ${params.expiresInMinutes} minutes and can only be used once. If you did not create this account, you can ignore this message.
      </p>
      ${teacherNoteHtml}
    </div>
  `;

  return sendTransactionalEmail({
    to: params.to,
    subject,
    text,
    html,
    category: "verification",
  });
}

export async function sendPasswordResetEmailMessage(params: {
  to: string;
  fullName: string;
  token: string;
  expiresInMinutes: number;
}): Promise<EmailDeliveryOutcome> {
  const baseUrl = emailOrigin();
  if (!baseUrl) return unusableOrigin();
  const isHttpsOrigin = baseUrl.toLowerCase().startsWith("https://");
  const resetUrl = `${baseUrl}/reset-password?email=${encodeURIComponent(
    params.to
  )}&token=${encodeURIComponent(params.token)}`;
  const safeUrl = escapeHtml(resetUrl);
  const safeName = escapeHtml(params.fullName);

  const subject = `Reset your ${APP_CONFIG.name} password`;
  const text = [
    `Hello ${params.fullName},`,
    "",
    `We received a request to reset the password for your ${APP_CONFIG.name} account.`,
    `Open the single-use recovery link below within ${params.expiresInMinutes} minutes to set a new password:`,
    "",
    resetUrl,
    "",
    "If you did not request a password reset, no changes have been made to your account.",
    "",
    `— ${APP_CONFIG.name} · ${APP_CONFIG.tagline}`,
  ].join("\n");

  const linkBlockHtml = isHttpsOrigin
    ? `
      <p style="margin:20px 0 10px;">
        <a href="${resetUrl}" style="display:inline-block;padding:10px 20px;border-radius:8px;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;">Set a New Password</a>
      </p>
      <p style="margin:0 0 14px;font-size:12px;color:#475569;word-break:break-all;">
        Direct link: <a href="${resetUrl}" style="color:#4f46e5;">${safeUrl}</a>
      </p>`
    : `
      <p style="margin:14px 0 6px;font-size:13px;color:#334155;">
        Copy and open this password recovery URL in your browser:
      </p>
      <div style="margin:0 0 14px;padding:10px 12px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#0f172a;word-break:break-all;">
        ${safeUrl}
      </div>`;

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:540px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;color:#0f172a;background:#ffffff;">
      ${buildEmailBrandHeaderHtml(baseUrl, isHttpsOrigin)}
      <h2 style="margin:0 0 12px;font-size:19px;color:#0f172a;">Reset your ${APP_CONFIG.name} password</h2>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">
        Hello ${safeName}, we received a request to reset the password for your ${APP_CONFIG.name} account.
      </p>
      ${linkBlockHtml}
      <p style="margin:14px 0 0;font-size:12px;color:#64748b;line-height:1.5;">
        This recovery link expires in ${params.expiresInMinutes} minutes and can only be used once. If you did not request a password reset, you can safely ignore this email.
      </p>
    </div>
  `;

  return sendTransactionalEmail({
    to: params.to,
    subject,
    text,
    html,
    category: "password_reset",
  });
}

export async function sendPasswordChangedConfirmationEmail(params: {
  to: string;
  fullName: string;
}): Promise<EmailDeliveryOutcome> {
  const baseUrl = emailOrigin();
  if (!baseUrl) return unusableOrigin();
  const isHttpsOrigin = baseUrl.toLowerCase().startsWith("https://");
  const safeName = escapeHtml(params.fullName);
  const timestamp = new Date().toUTCString();

  const subject = `Your ${APP_CONFIG.name} password was updated`;
  const text = [
    `Hello ${params.fullName},`,
    "",
    `This is a confirmation that the password for your ${APP_CONFIG.name} account was updated on ${timestamp}.`,
    "All previous sessions on other devices have been signed out for your security.",
    "",
    `Sign in at: ${baseUrl}/login`,
    "",
    `— ${APP_CONFIG.name} · ${APP_CONFIG.tagline}`,
  ].join("\n");

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:540px;margin:0 auto;padding:28px;border:1px solid #e2e8f0;border-radius:14px;color:#0f172a;background:#ffffff;">
      ${buildEmailBrandHeaderHtml(baseUrl, isHttpsOrigin)}
      <h2 style="margin:0 0 12px;font-size:20px;color:#0f172a;">Password Updated</h2>
      <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#334155;">
        Hello ${safeName}, the password for your ${APP_CONFIG.name} account was changed on <strong>${escapeHtml(
          timestamp
        )}</strong>.
      </p>
      <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">
        For your security, any prior active sessions have been signed out.
      </p>
    </div>
  `;

  return sendTransactionalEmail({
    to: params.to,
    subject,
    text,
    html,
    category: "password_changed",
  });
}
