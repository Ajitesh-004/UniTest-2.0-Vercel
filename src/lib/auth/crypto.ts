import "server-only";
import crypto from "node:crypto";

/**
 * Cryptographic authentication & session primitives for UniTest 2.0.
 *
 * - Uses Node's native `scrypt` KDF (N=16384, r=8, p=1, 64-byte derived key) with 16-byte CSPRNG salts.
 * - Uses `crypto.timingSafeEqual` to prevent timing side-channel attacks on password & HMAC checks.
 * - Signs HTTP-only session tokens with HMAC-SHA256 keyed by server-only `SESSION_SECRET`.
 * - Hashes one-time verification & password-reset codes with SHA-256 before database storage.
 */

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };
const KEY_LENGTH = 64;

export function getConfiguredSessionSeed(): string | undefined {
  const preview = process.env.VERCEL_ENV === "preview";
  const secretName = preview ? "PREVIEW_SESSION_SECRET" : "SESSION_SECRET";
  const configured = process.env[secretName]?.trim();
  if (
    (process.env.NODE_ENV === "production" || preview) &&
    (!configured ||
      configured === "replace_with_random_32_byte_hex_secret_in_production" ||
      configured.length < 24)
  ) {
    throw new Error(
      `${secretName} must be configured with a strong secret in this environment.`
    );
  }
  return preview ? `unitest-preview::${configured}` : configured;
}

function getSigningSecret(): Buffer {
  const seed = getConfiguredSessionSeed() || "unitest-dev-only-session-signing-key-v2-do-not-use-in-prod";
  return crypto.createHash("sha256").update(`unitest-session::${seed}`).digest();
}

export async function hashPasswordScrypt(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, KEY_LENGTH, SCRYPT_PARAMS, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifyPasswordScrypt(
  password: string,
  storedHash: string
): Promise<boolean> {
  try {
    const parts = storedHash.split("$");
    if (parts.length !== 3 || parts[0] !== "scrypt") return false;
    const salt = Buffer.from(parts[1]!, "base64url");
    const expected = Buffer.from(parts[2]!, "base64url");
    if (expected.length !== KEY_LENGTH) return false;

    const derived = await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(password, salt, KEY_LENGTH, SCRYPT_PARAMS, (err, key) => {
        if (err) reject(err);
        else resolve(key);
      });
    });

    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateNumericCode(digits = 6): string {
  const max = Math.pow(10, digits);
  const min = Math.pow(10, digits - 1);
  return String(crypto.randomInt(min, max));
}

export function generateOpaqueToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export interface SignedSessionClaims {
  sid: string;
  uid: string;
  provider: "server";
  iat: number;
  exp: number;
}

export function signSessionCookieValue(claims: SignedSessionClaims): string {
  const key = getSigningSecret();
  const payloadB64 = Buffer.from(JSON.stringify(claims), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", key)
    .update(payloadB64)
    .digest("base64url");
  return `${payloadB64}.${sig}`;
}

export function verifySessionCookieValue(
  cookieVal: string
): SignedSessionClaims | null {
  try {
    const parts = cookieVal.split(".");
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return null;

    const key = getSigningSecret();
    const expectedSig = crypto
      .createHmac("sha256", key)
      .update(payloadB64)
      .digest();
    const actualSig = Buffer.from(sigB64, "base64url");
    if (
      expectedSig.length !== actualSig.length ||
      !crypto.timingSafeEqual(expectedSig, actualSig)
    ) {
      return null;
    }

    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as SignedSessionClaims;

    if (
      !parsed?.sid ||
      !parsed?.uid ||
      parsed.provider !== "server" ||
      typeof parsed.exp !== "number" ||
      Date.now() >= parsed.exp * 1000
    ) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}
