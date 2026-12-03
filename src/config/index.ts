/**
 * Centralized application, Gemini AI, mastery scoring, authentication,
 * multi-collection database, upload, and cloud configuration.
 */

import {
  DOCUMENT_MIME_TYPES,
  HANDWRITTEN_MIME_TYPES,
  NODE_UPLOAD_LIMITS,
  VERCEL_UPLOAD_LIMITS,
} from "@/lib/assessments/upload-policy";

export const APP_CONFIG = {
  name: "UniTest",
  version: "2.0.0",
  tagline: "Intelligent Assessment. Personalized Learning.",
  description:
    "UniTest is an intelligent assessment platform that helps students identify knowledge gaps, receive personalized feedback and master concepts, while empowering educators to create high-quality assessments and monitor learning progress.",
} as const;

export const GEMINI_CONFIG = {
  get primaryModel(): string {
    return process.env.GEMINI_MODEL_PRIMARY?.trim() || "gemini-3.5-flash-lite";
  },
  get reasoningModel(): string {
    return process.env.GEMINI_MODEL_REASONING?.trim() || "gemini-3.5-flash-lite";
  },
  get fallbackModels(): string[] {
    const envFallback = process.env.GEMINI_MODEL_FALLBACK?.trim();
    const defaults = ["gemini-3.8-flash", "gemini-3.5-flash"];
    if (!envFallback) return defaults;
    return Array.from(
      new Set(
        envFallback
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean)
          .concat(defaults)
      )
    );
  },
  retry: {
    // One retry per model, reserving capacity for distinct fallbacks.
    maxAttempts: 2,
    maxModels: 4,
    maxRequests: 6,
    baseDelayMs: 900,
    maxDelayMs: 6500,
    // Leave room for route work and, during grading, a second synthesis call.
    structuredAttemptTimeoutMs: 40_000,
    structuredDeadlineMs: 55_000,
    streamStartTimeoutMs: 18_000,
    streamDeadlineMs: 75_000,
  },
  generation: {
    questionTemperature: 0.4,
    evaluationTemperature: 0.15,
    tutorTemperature: 0.45,
  },
} as const;

export const AUTH_CONFIG = {
  /**
   * "firebase": Uses Firebase Auth + Firebase Admin session verification.
   * "server": Uses cryptographic scrypt password hashing + HMAC-SHA256 HTTP-only session cookies
   *           backed by the active DatabaseAdapter (Firestore in prod, persistent local DB in dev).
   */
  get provider(): "firebase" | "server" {
    const explicit = process.env.AUTH_PROVIDER?.trim().toLowerCase();
    if (explicit === "firebase") return "firebase";
    if (explicit === "server") return "server";
    return process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim()
      ? "firebase"
      : "server";
  },
  sessionCookieName: "unitest_session",
  sessionMaxAgeSeconds: 60 * 60 * 24 * 7, // 7 days
  verificationTtlMinutes: 15,
  verificationMaxAttempts: 5,
  resendCooldownSeconds: 60,
  resetTokenTtlMinutes: 30,
  get teacherApprovalCode(): string | undefined {
    const code = process.env.TEACHER_APPROVAL_CODE?.trim();
    return code || undefined;
  },
  get adminDiagnosticsEmails(): string[] {
    const raw = process.env.ADMIN_DIAGNOSTICS_EMAILS?.trim();
    if (!raw) return [];
    return raw
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
  },
} as const;

export const EMAIL_CONFIG = {
  /**
   * Transactional email provider for account verification & password recovery:
   * - "smtp": Standard SMTP transport (Gmail App Password, Zoho Mail, Brevo, SES, SendGrid, etc.)
   * - "resend": Resend HTTPS REST API (RESEND_API_KEY)
   * - "none": Unconfigured (emails cannot be delivered externally until credentials are provided)
   */
  get provider(): "smtp" | "resend" | "none" {
    const explicit = process.env.EMAIL_PROVIDER?.trim().toLowerCase();
    if (explicit === "resend") {
      return this.resendApiKey ? "resend" : "none";
    }
    if (explicit === "smtp") {
      return this.smtp.host && this.smtp.user && this.smtp.pass ? "smtp" : "none";
    }
    if (explicit === "none") return "none";

    if (this.resendApiKey) return "resend";
    if (this.smtp.host && this.smtp.user && this.smtp.pass) return "smtp";
    return "none";
  },
  get fromAddress(): string {
    const raw = process.env.EMAIL_FROM?.trim();
    if (raw) {
      const missingAngles = raw.match(
        /^([^<>@]+?)\s+([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})$/
      );
      if (missingAngles) {
        return `${missingAngles[1]!.trim()} <${missingAngles[2]!.trim()}>`;
      }
      return raw;
    }
    return this.smtp.user
      ? `UniTest <${this.smtp.user}>`
      : "UniTest <no-reply@unitest.app>";
  },
  get resendApiKey(): string | undefined {
    const key = process.env.RESEND_API_KEY?.trim();
    return key || undefined;
  },
  smtp: {
    get host(): string | undefined {
      return process.env.SMTP_HOST?.trim() || undefined;
    },
    get port(): number {
      const parsed = Number(process.env.SMTP_PORT);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 587;
    },
    get secure(): boolean {
      if (process.env.SMTP_SECURE === "true") return true;
      if (process.env.SMTP_SECURE === "false") return false;
      return this.port === 465;
    },
    get user(): string | undefined {
      return process.env.SMTP_USER?.trim() || undefined;
    },
    get pass(): string | undefined {
      return process.env.SMTP_PASS?.trim() || undefined;
    },
  },
  get supportEmail(): string | undefined {
    return (
      process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() ||
      process.env.SUPPORT_EMAIL?.trim() ||
      undefined
    );
  },
} as const;

export const DB_CONFIG = {
  /**
   * "postgres":  NeonDB Serverless PostgreSQL (Primary permanent database across Cloud Run & Vercel).
   * "firestore": Google Cloud Firestore (Optional cloud alternative).
   * "local":     Persistent local file database (.data/unitest-db.json) for development & automated tests ONLY.
   */
  get provider(): "postgres" | "firestore" | "local" {
    const explicit = process.env.DB_PROVIDER?.trim().toLowerCase();
    if (explicit === "postgres" || explicit === "postgresql" || explicit === "neon") {
      return "postgres";
    }
    if (explicit === "firestore") return "firestore";
    if (explicit === "local") return "local";
    if (this.databaseUrl) return "postgres";
    if (process.env.FIRESTORE_ENABLED === "true") return "firestore";
    return process.env.NODE_ENV === "production" ? "postgres" : "local";
  },
  get databaseUrl(): string | undefined {
    const value = process.env.VERCEL_ENV === "preview"
      ? process.env.PREVIEW_DATABASE_URL
      : process.env.DATABASE_URL;
    const url = value?.trim();
    return url || undefined;
  },
  get localDbPath(): string {
    return process.env.UNITEST_LOCAL_DB_PATH?.trim() || ".data/unitest-db.json";
  },
  get allowLocalDbInProduction(): boolean {
    // Strictly false by default in production so containers never silently fall back to ephemeral disk
    return process.env.ALLOW_EPHEMERAL_LOCAL_DB === "true";
  },
} as const;

export const UPLOAD_CONFIG = {
  get isVercelRuntime(): boolean {
    return Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  },
  get maxUploadSizeMb(): number {
    const mib = 1024 * 1024;
    const parsed = Number(process.env.MAX_UPLOAD_SIZE_MB);
    const defaults = this.isVercelRuntime ? VERCEL_UPLOAD_LIMITS : NODE_UPLOAD_LIMITS;
    const defaultMb = defaults.documentBytes / mib;
    const hardCapMb = this.isVercelRuntime ? defaultMb : 45;
    if (Number.isFinite(parsed) && parsed >= 1 / mib) {
      return Math.min(parsed, hardCapMb);
    }
    return defaultMb;
  },
  get maxUploadBytes(): number {
    return Math.floor(this.maxUploadSizeMb * 1024 * 1024);
  },
  get maxHandwrittenImageBytes(): number {
    return (this.isVercelRuntime ? VERCEL_UPLOAD_LIMITS : NODE_UPLOAD_LIMITS).handwrittenBytes;
  },
  get maxSerializedRequestBytes(): number {
    return (this.isVercelRuntime ? VERCEL_UPLOAD_LIMITS : NODE_UPLOAD_LIMITS).requestBytes;
  },
  get limits() {
    return {
      documentBytes: this.maxUploadBytes,
      handwrittenBytes: this.maxHandwrittenImageBytes,
      requestBytes: this.maxSerializedRequestBytes,
    };
  },
  allowedDocumentMimeTypes: DOCUMENT_MIME_TYPES,
  allowedHandwrittenMimeTypes: HANDWRITTEN_MIME_TYPES,
} as const;

export const ASSESSMENT_DEFAULTS = {
  defaultQuestionCount: 6,
  minQuestionCount: 3,
  maxQuestionCount: 25,
  defaultDurationMinutes: 20,
  bloomLevels: [
    "remember",
    "understand",
    "apply",
    "analyze",
    "evaluate",
    "create",
  ] as const,
  difficultyLevels: ["easy", "medium", "hard"] as const,
  questionTypes: [
    "mcq",
    "true_false",
    "short_answer",
    "long_answer",
    "application",
  ] as const,
} as const;

export const MASTERY_CONFIG = {
  thresholds: {
    criticalMax: 39,
    developingMax: 64,
    proficientMax: 84,
  },
  singleItemConfidenceFactor: 0.88,
  recencyWeight: 0.65,
  historicalWeight: 0.35,
  progressionBonus: 4,
  difficultyWeights: {
    easy: 0.85,
    medium: 1.0,
    hard: 1.2,
  },
  bloomWeights: {
    remember: 0.85,
    understand: 0.92,
    apply: 1.0,
    analyze: 1.08,
    evaluate: 1.14,
    create: 1.2,
  },
} as const;

export const RATE_LIMIT_CONFIG = {
  aiGeneratePerMinute: 12,
  aiEvaluatePerMinute: 15,
  aiAdaptivePerMinute: 12,
  aiTutorPerMinute: 25,
  aiRegeneratePerMinute: 20,
  aiAuditPerMinute: 12,
  authLoginPerMinute: 12,
  authSignupPerMinute: 8,
  authVerifyPerMinute: 12,
  authResendPerMinute: 4,
  authPasswordResetPerMinute: 6,
  authTeacherApprovalPerMinute: 8,
} as const;

export const CLOUD_CONFIG = {
  get firestoreEnabled(): boolean {
    return (
      process.env.FIRESTORE_ENABLED === "true" ||
      DB_CONFIG.provider === "firestore"
    );
  },
  get googleCloudProject(): string | undefined {
    const val =
      process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim();
    return val || undefined;
  },
  get firestoreCollectionPrefix(): string {
    return process.env.FIRESTORE_COLLECTION_PREFIX?.trim() || "unitest_v2";
  },
  get rateLimitPerMinute(): number {
    const parsed = Number(process.env.RATE_LIMIT_REQUESTS_PER_MINUTE);
    return Number.isFinite(parsed) && parsed >= 5 ? parsed : 40;
  },
} as const;
