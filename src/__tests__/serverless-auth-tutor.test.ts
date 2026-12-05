import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as forgotPassword } from "@/app/api/auth/forgot-password/route";
import { GET as authStatus } from "@/app/api/auth/me/route";
import { POST as resetPassword } from "@/app/api/auth/reset-password/route";
import { POST as tutorStream } from "@/app/api/tutor/stream/route";
import { getApplicationOrigin } from "@/lib/app-origin";
import { attachAuthSessionCookie, clearAuthSessionCookie, registerUserAccount, resolveUserFromCookieValue } from "@/lib/auth/service";
import { sha256Hex, signSessionCookieValue, verifySessionCookieValue, type SignedSessionClaims } from "@/lib/auth/crypto";
import { flushDatabaseWritesForTests, getDatabaseAdapter, resetDatabaseAdapterCacheForTests } from "@/lib/db/adapter";
import { sendAccountVerificationEmail, sendPasswordResetEmailMessage } from "@/lib/email/service";
import { verifyCsrfOrigin } from "@/lib/security";
import { getClientRateKey } from "@/lib/session";
import { readTutorStream } from "@/lib/tutor-stream";

const external = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn(),
  tutor: vi.fn(),
  cookie: "",
}));

vi.mock("nodemailer", () => ({ default: { createTransport: external.createTransport } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => external.cookie ? { value: external.cookie } : undefined }),
}));
vi.mock("@/lib/gemini/tutor", () => ({ streamContextualTutorReply: external.tutor }));

const BASE = "http://localhost:3000";
const MAIL = "fixture@example.invalid";
let fixtureDir: string;
let fixturePath: string;

beforeEach(() => {
  fixtureDir = mkdtempSync(join(tmpdir(), "unitest-serverless-"));
  fixturePath = join(fixtureDir, "fixture.json");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("DB_PROVIDER", "local");
  vi.stubEnv("AUTH_PROVIDER", "server");
  vi.stubEnv("SESSION_SECRET", "synthetic-session-secret-for-independent-instances");
  vi.stubEnv("UNITEST_LOCAL_DB_PATH", fixturePath);
  vi.stubEnv("APP_BASE_URL", BASE);
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("K_SERVICE", "");
  vi.stubEnv("EMAIL_PROVIDER", "smtp");
  vi.stubEnv("SMTP_HOST", "smtp.example.invalid");
  vi.stubEnv("SMTP_PORT", "465");
  vi.stubEnv("SMTP_SECURE", "");
  vi.stubEnv("SMTP_USER", MAIL);
  vi.stubEnv("SMTP_PASS", fixturePath);
  external.cookie = "";
  external.createTransport.mockReset().mockReturnValue({ sendMail: external.sendMail });
  external.sendMail.mockReset().mockResolvedValue({ accepted: [MAIL], rejected: [] });
  external.tutor.mockReset();
});

afterEach(async () => {
  await flushDatabaseWritesForTests();
  resetDatabaseAdapterCacheForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(fixturePath, { force: true });
  rmdirSync(fixtureDir);
});

function post(path: string, body: object, headers: HeadersInit = {}) {
  return new Request(`${BASE}${path}`, {
    method: "POST",
    headers: new Headers({ "Content-Type": "application/json", ...headers }),
    body: JSON.stringify(body),
  });
}

describe("Trusted origins and portable sessions (disposable local fixture)", () => {
  it.each([
    [{ DB_PROVIDER: "firestore" }, /Firestore storage has been retired/],
    [{ FIRESTORE_ENABLED: "true", DB_PROVIDER: "postgres" }, /Firestore storage has been retired/],
    [{ DB_PROVIDER: "legacy" }, /DB_PROVIDER must be postgres/],
    [{ AUTH_PROVIDER: "firebase" }, /AUTH_PROVIDER must be server/],
    [{ AUTH_PROVIDER: "", NEXT_PUBLIC_FIREBASE_API_KEY: "synthetic-retired-browser-config" }, /Legacy Firebase Auth configuration/],
  ] as const)("rejects an invalid provider configuration before accessing data (%#)", async (env, message) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    expect(() => getDatabaseAdapter()).toThrow(message);
    const response = await authStatus();
    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatch(message);
    expect(external.sendMail).not.toHaveBeenCalled();
  });

  it("rejects a correctly signed session for a retired provider while preserving server sessions", async () => {
    const { sessionCookieValue } = await registerUserAccount({
      email: MAIL, fullName: "Synthetic Learner", password: "FixturePassword123", role: "student",
    });
    const current = verifySessionCookieValue(sessionCookieValue)!;
    const retired = signSessionCookieValue({ ...current, provider: "firebase" } as unknown as SignedSessionClaims);
    await expect(resolveUserFromCookieValue(retired)).resolves.toBeNull();
    await expect(resolveUserFromCookieValue(sessionCookieValue)).resolves.toMatchObject({ sid: current.sid });
  });

  it("recognizes the same cookie after a new adapter instance and honors revocation", async () => {
    const { sessionCookieValue, user } = await registerUserAccount({
      email: MAIL, fullName: "Synthetic Learner", password: "FixturePassword123", role: "student",
    });
    await flushDatabaseWritesForTests();
    resetDatabaseAdapterCacheForTests();
    const authenticated = await resolveUserFromCookieValue(sessionCookieValue);
    expect(authenticated?.user).toMatchObject({ uid: user.uid, role: "student", emailVerified: false });
    await getDatabaseAdapter().revokeSession(authenticated!.sid);
    await flushDatabaseWritesForTests();
    resetDatabaseAdapterCacheForTests();
    await expect(resolveUserFromCookieValue(sessionCookieValue)).resolves.toBeNull();
  });

  it("sets a host-only HttpOnly Lax cookie and uses Secure in production, including logout", () => {
    const local = new Headers();
    attachAuthSessionCookie(local, "cookie");
    expect(local.get("set-cookie")).toMatch(/Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+/);
    expect(local.get("set-cookie")).not.toMatch(/Secure|Domain=/);
    vi.stubEnv("NODE_ENV", "production");
    const production = new Headers();
    attachAuthSessionCookie(production, "cookie");
    expect(production.get("set-cookie")).toContain("; Secure");
    clearAuthSessionCookie(production);
    expect(production.get("set-cookie")).toMatch(/Max-Age=0; Secure/);
  });

  it.each(["", "http://public.example.org", "https://localhost", "https://public.example.org/path",
    "https://user@public.example.org", "https://public.example.org/?x=1"])(
    "rejects an unsafe production origin (%#)", (origin) => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("APP_BASE_URL", origin);
      expect(() => getApplicationOrigin()).toThrow("application origin");
    }
  );

  it("accepts the preview branch origin and refuses to email links to production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_URL", "preview-build.vercel.app");
    vi.stubEnv("VERCEL_BRANCH_URL", "preview-branch.vercel.app");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "unitest-prod.vercel.app");
    vi.stubEnv("APP_BASE_URL", "https://preview-branch.vercel.app");
    expect(getApplicationOrigin()).toBe("https://preview-branch.vercel.app");
    vi.stubEnv("APP_BASE_URL", "https://unitest-prod.vercel.app");
    await expect(sendPasswordResetEmailMessage({
      token: "synthetic-token", to: MAIL, fullName: "Synthetic Learner", expiresInMinutes: 20,
    })).resolves.toMatchObject({ sent: false });
    expect(external.sendMail).not.toHaveBeenCalled();
  });

  it("uses the configured production origin despite request Host and forwarded headers", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("APP_BASE_URL", "https://unitest.in");
    const headers = { host: "untrusted.invalid", "x-forwarded-host": "untrusted.invalid" };
    const request = (origin: string) => new Request("http://internal.invalid/submit", {
      method: "POST", headers: { ...headers, origin },
    });
    expect(() => verifyCsrfOrigin(request("https://unitest.in"))).not.toThrow();
    expect(() => verifyCsrfOrigin(request("https://untrusted.invalid"))).toThrow("application origin");
    expect(() => verifyCsrfOrigin(request("http://unitest.in"))).toThrow("application origin");
    const rateRequest = new Request(BASE, { headers: {
      "x-forwarded-for": "203.0.113.6", "x-real-ip": "198.51.100.8",
    } });
    await expect(getClientRateKey("fallback", rateRequest)).resolves.toBe("203.0.113.6");
    const forged = new Request(BASE, { headers: { "x-real-ip": "198.51.100.8" } });
    await expect(getClientRateKey("fallback", forged)).resolves.toBe("fallback");
  });
});

describe("Gmail SMTP transport (mocked)", () => {
  it.each([["465", true], ["587", false]] as const)("awaits port %s with verified TLS and trusted verification/reset links", async (port, secure) => {
    vi.stubEnv("SMTP_PORT", port);
    vi.stubEnv("APP_BASE_URL", "https://unitest.in");
    const token = "synthetic-link-token";
    let finish: (outcome: object) => void = () => {};
    external.sendMail.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    let completed = false;
    const outcome = sendAccountVerificationEmail({
      to: MAIL, fullName: "Synthetic Learner", role: "student", code: "123456", token, expiresInMinutes: 10,
    }).then((value) => { completed = true; return value; });
    expect(completed).toBe(false);
    expect(external.createTransport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      port: Number(port), secure, requireTLS: !secure, pool: false,
      tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
      connectionTimeout: 8000, greetingTimeout: 5000, socketTimeout: 8000,
    }));
    finish({ accepted: [MAIL], rejected: [] });
    await expect(outcome).resolves.toMatchObject({ sent: true });
    await sendPasswordResetEmailMessage({ to: MAIL, fullName: "Synthetic Learner", token, expiresInMinutes: 20 });
    expect(external.createTransport).toHaveBeenCalledOnce();
    expect(external.sendMail.mock.calls[0]?.[0].text).toContain("https://unitest.in/verify-email?");
    expect(external.sendMail.mock.calls[1]?.[0].text).toContain("https://unitest.in/reset-password?");
  });

  it("keeps a possibly delivered reset token valid after a timeout and returns the same recovery response", async () => {
    const { user } = await registerUserAccount({
      email: MAIL, fullName: "Synthetic Learner", password: "FixturePassword123", role: "student",
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    external.sendMail.mockRejectedValueOnce(Object.assign(new Error("synthetic-private-SMTP-reply"), { code: "ETIMEDOUT" }));
    const known = await forgotPassword(post("/api/auth/forgot-password", { email: MAIL }));
    const unknown = await forgotPassword(post("/api/auth/forgot-password", { email: "other@example.invalid" }));
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    const knownBody = await known.json();
    expect(knownBody).toEqual(await unknown.json());
    expect(knownBody).not.toHaveProperty("token");
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic-private-SMTP-reply");

    const resetMail = external.sendMail.mock.calls.at(-1)?.[0]?.text as string;
    const token = resetMail.match(/token=([\w-]+)/)?.[1];
    expect(token).toBeDefined();
    expect((await getDatabaseAdapter().getCredentialByUid(user.uid))?.resetTokenHash).toBe(sha256Hex(token!));
    const response = await resetPassword(post("/api/auth/reset-password", { action: "validate", email: MAIL, token }));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ valid: true });
    expect(external.sendMail).toHaveBeenCalledTimes(2);
  });

  it("does not clear a newer reset attempt when handling an earlier SMTP failure", async () => {
    const { user } = await registerUserAccount({
      email: MAIL, fullName: "Synthetic Learner", password: "FixturePassword123", role: "student",
    });
    const adapter = getDatabaseAdapter();
    const credential = await adapter.getCredentialByUid(user.uid);
    await adapter.saveCredential({ ...credential!, resetTokenHash: "new-hash" });
    await adapter.clearFailedCredentialEmail({ uid: user.uid, type: "reset", tokenHash: "old-hash" });
    expect((await adapter.getCredentialByUid(user.uid))?.resetTokenHash).toBe("new-hash");
  });
});

describe("Tutor NDJSON through the route and client reader (mocked model)", () => {
  const encoder = new TextEncoder();
  const line = (event: object) => encoder.encode(JSON.stringify(event) + "\n");

  async function authenticateTutor() {
    const { sessionCookieValue, user } = await registerUserAccount({
      email: MAIL, fullName: "Synthetic Learner", password: "FixturePassword123", role: "student",
    });
    await getDatabaseAdapter().saveUser({ ...user, emailVerified: true });
    external.cookie = sessionCookieValue;
    return user;
  }

  it("delivers visible text before completion, handles split UTF-8, and supplies a single terminal reply", async () => {
    const user = await authenticateTutor();
    let writer!: ReadableStreamDefaultController<Uint8Array>;
    external.tutor.mockResolvedValue(new ReadableStream<Uint8Array>({ start(stream) { writer = stream; } }));
    const req = post("/api/tutor/stream", { message: "What is a derivative?", intent: "explain" });
    const response = await tutorStream(req);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store, no-transform");
    expect(response.headers.get("vercel-cdn-cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    expect(external.tutor.mock.calls[0]?.[2]).toBe(req.signal);
    let onVisible: (value: string) => void = () => {};
    const first = new Promise<string>((resolve) => { onVisible = resolve; });
    const onText = vi.fn(onVisible);
    const reading = readTutorStream(response.body!, onText, new AbortController().signal);
    const chunk = line({ type: "delta", content: "Slope ∑" });
    const split = chunk.indexOf(0xe2) + 1;
    writer.enqueue(chunk.slice(0, split));
    writer.enqueue(chunk.slice(split));
    await expect(first).resolves.toBe("Slope ∑");
    expect(await getDatabaseAdapter().getTutorConversation(user.uid)).toEqual([]);
    writer.enqueue(line({ type: "done", content: "Slope ∑ explained.", groundingType: "general_knowledge" }));
    writer.enqueue(line({ type: "done", content: "duplicate" }));
    await expect(reading).resolves.toMatchObject({ content: "Slope ∑ explained." });
    expect(onText).toHaveBeenCalledOnce();
    expect(external.tutor).toHaveBeenCalledOnce();
  });

  it.each(["disconnect", "EOF", "error"])("never completes or persists a partial stream after %s", async (failure) => {
    const user = await authenticateTutor();
    const cancel = vi.fn();
    let writer!: ReadableStreamDefaultController<Uint8Array>;
    external.tutor.mockResolvedValue(new ReadableStream<Uint8Array>({ start(s) { writer = s; }, cancel }));
    const response = await tutorStream(post("/api/tutor/stream", { message: "Help with a derivative", intent: "explain" }));
    const abort = new AbortController();
    let onVisible: () => void = () => {};
    const first = new Promise<void>((resolve) => { onVisible = resolve; });
    const reading = expect(readTutorStream(response.body!, onVisible, abort.signal)).rejects.toThrow();
    writer.enqueue(line({ type: "delta", content: "Partial" }));
    await first;
    if (failure === "disconnect") abort.abort();
    if (failure === "EOF") writer.close();
    if (failure === "error") writer.enqueue(line({ type: "error", error: "Tutor interrupted" }));
    await reading;
    if (failure !== "EOF") expect(cancel).toHaveBeenCalledOnce();
    expect(await getDatabaseAdapter().getTutorConversation(user.uid)).toEqual([]);
    expect(external.tutor).toHaveBeenCalledOnce();
  });
});
