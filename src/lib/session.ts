import "server-only";
import crypto from "node:crypto";
import { isIP } from "node:net";
import { cookies, headers } from "next/headers";
import { getAuthenticatedSession } from "@/lib/auth/service";
import type { UserProfile } from "@/lib/schemas";

/**
 * Resolves either the authenticated user (`user:<uid>`) or an isolated guest session (`ws_<id>`).
 * Keeps authenticated accounts strictly separated from anonymous guest sessions.
 */

const WORKSPACE_COOKIE_NAME = "unitest_ws_id";

export interface ResolvedActorScope {
  kind: "authenticated" | "guest";
  workspaceId: string;
  user: UserProfile | null;
  isNewGuestCookie: boolean;
}

export async function resolveActorScope(): Promise<ResolvedActorScope> {
  const authSession = await getAuthenticatedSession();
  if (authSession) {
    return {
      kind: "authenticated",
      workspaceId: `user:${authSession.user.uid}`,
      user: authSession.user,
      isNewGuestCookie: false,
    };
  }

  const cookieStore = await cookies();
  const existing = cookieStore.get(WORKSPACE_COOKIE_NAME)?.value;
  if (existing && /^ws_[a-zA-Z0-9_-]{16,64}$/.test(existing)) {
    return {
      kind: "guest",
      workspaceId: existing,
      user: null,
      isNewGuestCookie: false,
    };
  }

  const freshId = `ws_${crypto.randomBytes(16).toString("base64url")}`;
  return {
    kind: "guest",
    workspaceId: freshId,
    user: null,
    isNewGuestCookie: true,
  };
}

export async function getOrCreateWorkspaceId(): Promise<{
  workspaceId: string;
  isNew: boolean;
  user: UserProfile | null;
}> {
  const scope = await resolveActorScope();
  return {
    workspaceId: scope.workspaceId,
    isNew: scope.isNewGuestCookie,
    user: scope.user,
  };
}

export function attachWorkspaceCookieHeader(
  headersObj: Headers,
  workspaceId: string
): void {
  if (workspaceId.startsWith("user:")) return;
  const isProd = process.env.NODE_ENV === "production";
  const parts = [
    `${WORKSPACE_COOKIE_NAME}=${workspaceId}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${60 * 60 * 24 * 30}`,
  ];
  if (isProd) parts.push("Secure");
  headersObj.append("Set-Cookie", parts.join("; "));
}

/**
 * Extracts a spoof-resistant client IP / rate-limit identifier.
 *
 * Anti-Spoofing Rules:
 * Vercel overwrites X-Forwarded-For. Cloud Run appends its connecting client.
 * Other runtimes use the caller's scope when no trusted client IP is available.
 */
export async function getClientRateKey(
  fallbackWorkspaceId: string,
  request?: Request
): Promise<string> {
  let getHdr: (name: string) => string | null = () => null;

  if (request) {
    getHdr = (name: string) => request.headers.get(name);
  } else {
    try {
      const hdrs = await headers();
      getHdr = (name: string) => hdrs.get(name);
    } catch {
      return fallbackWorkspaceId;
    }
  }

  if (process.env.VERCEL || process.env.VERCEL_ENV) {
    const vercelIp = getHdr("x-forwarded-for")?.trim();
    return vercelIp && isIP(vercelIp) ? vercelIp : fallbackWorkspaceId;
  }

  if (process.env.K_SERVICE) {
    const cloudRunIp = getHdr("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (cloudRunIp && isIP(cloudRunIp)) return cloudRunIp;
  }
  return fallbackWorkspaceId;
}
