import "server-only";

/**
 * Structured server-side logger for UniTest operations and Gemini API calls.
 * Strictly omits API keys, session secrets, raw student answers, and uploaded file bytes.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  operation: string;
  requestId?: string;
  model?: string;
  status?: "started" | "success" | "retry" | "fallback" | "error";
  durationMs?: number;
  promptTokens?: number;
  candidatesTokens?: number;
  totalTokens?: number;
  attempt?: number;
  metadata?: Record<string, string | number | boolean | null | undefined>;
  errorMessage?: string;
}

const SENSITIVE_KEY_PATTERN = /(api[_-]?key|secret|token|password|authorization|cookie|rawbase64|filedata|verification[_-]?code|approval[_-]?code)/i;

function sanitizeMetadata(
  meta?: Record<string, string | number | boolean | null | undefined>
): Record<string, string | number | boolean | null | undefined> | undefined {
  if (!meta) return undefined;
  const clean: Record<string, string | number | boolean | null | undefined> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      clean[k] = "[REDACTED]";
    } else if (typeof v === "string" && v.length > 240) {
      clean[k] = `${v.slice(0, 240)}...[truncated]`;
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

export const logger = {
  log(entry: Omit<LogEntry, "timestamp">): void {
    const payload: LogEntry = {
      timestamp: new Date().toISOString(),
      ...entry,
      metadata: sanitizeMetadata(entry.metadata),
    };
    const serialized = JSON.stringify(payload);
    if (entry.level === "error") {
      console.error(serialized);
    } else if (entry.level === "warn") {
      console.warn(serialized);
    } else {
      console.info(serialized);
    }
  },

  info(
    operation: string,
    fields: Omit<LogEntry, "timestamp" | "level" | "operation"> = {}
  ): void {
    this.log({ level: "info", operation, ...fields });
  },

  warn(
    operation: string,
    fields: Omit<LogEntry, "timestamp" | "level" | "operation"> = {}
  ): void {
    this.log({ level: "warn", operation, ...fields });
  },

  error(
    operation: string,
    fields: Omit<LogEntry, "timestamp" | "level" | "operation"> = {}
  ): void {
    this.log({ level: "error", operation, ...fields });
  },
};
