import "server-only";
import { CLOUD_CONFIG } from "@/config";

/**
 * Primary Firebase Admin SDK Adapter (`AUTH_PROVIDER=firebase`).
 * Verifies Firebase ID tokens and mints/verifies HTTP-only Firebase Session Cookies
 * without changing any application-level RBAC or route logic.
 */

let adminAuthInstance: import("firebase-admin/auth").Auth | null = null;

export async function getFirebaseAdminAuth(): Promise<
  import("firebase-admin/auth").Auth
> {
  if (adminAuthInstance) return adminAuthInstance;

  const { getApps, initializeApp, cert, applicationDefault } = await import(
    "firebase-admin/app"
  );
  const { getAuth } = await import("firebase-admin/auth");

  const existing = getApps()[0];
  if (existing) {
    adminAuthInstance = getAuth(existing);
    return adminAuthInstance;
  }

  const projectId = CLOUD_CONFIG.googleCloudProject;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");

  const app =
    projectId && clientEmail && privateKey
      ? initializeApp({
          credential: cert({ projectId, clientEmail, privateKey }),
          projectId,
        })
      : initializeApp({
          credential: applicationDefault(),
          ...(projectId ? { projectId } : {}),
        });

  adminAuthInstance = getAuth(app);
  return adminAuthInstance;
}
