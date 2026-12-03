"use client";

/**
 * Browser-side Firebase Authentication helper (active when NEXT_PUBLIC_FIREBASE_API_KEY is configured).
 */

let firebaseAppPromise: Promise<import("firebase/auth").Auth | null> | null =
  null;

export function isFirebaseClientConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim() &&
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim()
  );
}

export async function getFirebaseBrowserAuth(): Promise<
  import("firebase/auth").Auth | null
> {
  if (!isFirebaseClientConfigured()) return null;
  if (!firebaseAppPromise) {
    firebaseAppPromise = (async () => {
      const { getApps, initializeApp } = await import("firebase/app");
      const { getAuth } = await import("firebase/auth");
      const app =
        getApps()[0] ??
        initializeApp({
          apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
          authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
          projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
          appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
        });
      return getAuth(app);
    })();
  }
  return firebaseAppPromise;
}
