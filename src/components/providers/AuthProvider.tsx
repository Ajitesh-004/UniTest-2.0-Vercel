"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getFirebaseBrowserAuth,
  isFirebaseClientConfigured,
} from "@/lib/auth/firebase-client";
import type { AccountRole, UserProfile } from "@/lib/schemas";
import { clearLegacyWorkspaceCache, clearSessionDrafts, SIGN_OUT_CHANNEL } from "@/lib/assessments/workspace-browser";

interface SignupClientPayload {
  fullName: string;
  email: string;
  password: string;
  role: AccountRole;
  teacherApprovalCode?: string;
  institution?: string;
  academicLevel?: string;
  department?: string;
  specialization?: string;
}

interface AuthContextValue {
  user: UserProfile | null;
  authLoading: boolean;
  authProvider: "firebase" | "server";
  emailDeliveryConfigured: boolean;
  refreshUser: () => Promise<UserProfile | null>;
  signup: (
    payload: SignupClientPayload
  ) => Promise<UserProfile & { _initialEmailSent?: boolean }>;
  login: (email: string, password: string) => Promise<UserProfile>;
  logout: () => Promise<void>;
  updateProfile: (
    updates: Partial<
      Pick<
        UserProfile,
        | "fullName"
        | "institution"
        | "academicLevel"
        | "department"
        | "specialization"
        | "shareProgressWithClassrooms"
      >
    >
  ) => Promise<UserProfile>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authProvider, setAuthProvider] = useState<"firebase" | "server">("server");
  const [emailDeliveryConfigured, setEmailDeliveryConfigured] = useState(false);
  const inflightRefreshRef = useRef<Promise<UserProfile | null> | null>(null);
  const authEpoch = useRef(0);
  const channelRef = useRef<BroadcastChannel | null>(null);

  const clearSignedOutState = useCallback(() => {
    authEpoch.current++;
    inflightRefreshRef.current = null;
    try {
      clearLegacyWorkspaceCache(window.localStorage);
    } catch {
      // Storage can be unavailable.
    }
    try {
      clearSessionDrafts(window.sessionStorage);
    } catch {
      // Storage can be unavailable.
    }
    setUser(null);
    setAuthLoading(false);
  }, []);

  const refreshUser = useCallback(async (): Promise<UserProfile | null> => {
    if (inflightRefreshRef.current) {
      return inflightRefreshRef.current;
    }

    const epoch = authEpoch.current;
    const req = (async () => {
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        if (epoch !== authEpoch.current) return null;
        if (!res.ok) {
          setUser(null);
          return null;
        }
        const data = await res.json();
        if (epoch !== authEpoch.current) return null;
        if (data.authProvider === "firebase" || data.authProvider === "server") {
          setAuthProvider(data.authProvider);
        }
        if (typeof data.emailDeliveryConfigured === "boolean") {
          setEmailDeliveryConfigured(data.emailDeliveryConfigured);
        }
        const resolved = (data.user as UserProfile | null) ?? null;
        setUser(resolved);
        return resolved;
      } catch {
        if (epoch === authEpoch.current) setUser(null);
        return null;
      } finally {
        if (epoch === authEpoch.current) {
          setAuthLoading(false);
          inflightRefreshRef.current = null;
        }
      }
    })();

    inflightRefreshRef.current = req;
    return req;
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(SIGN_OUT_CHANNEL);
    channelRef.current = channel;
    channel.onmessage = (event) => {
      if (event.data === "signed-out") clearSignedOutState();
    };
    return () => {
      channel.close();
      channelRef.current = null;
    };
  }, [clearSignedOutState]);

  const signup = useCallback(
    async (payload: SignupClientPayload): Promise<UserProfile> => {
      let firebaseIdToken: string | undefined;

      if (authProvider === "firebase" && isFirebaseClientConfigured()) {
        const fbAuth = await getFirebaseBrowserAuth();
        if (fbAuth) {
          const { createUserWithEmailAndPassword, sendEmailVerification } =
            await import("firebase/auth");
          const cred = await createUserWithEmailAndPassword(
            fbAuth,
            payload.email.trim(),
            payload.password
          );
          await sendEmailVerification(cred.user).catch(() => {});
          firebaseIdToken = await cred.user.getIdToken();
        }
      }

      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          ...(firebaseIdToken ? { firebaseIdToken } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Signup failed.");
      }

      if (typeof data.emailDeliveryConfigured === "boolean") {
        setEmailDeliveryConfigured(data.emailDeliveryConfigured);
      }
      setUser(data.user);
      return Object.assign({}, data.user as UserProfile, {
        _initialEmailSent: Boolean(data.emailSent),
      });
    },
    [authProvider]
  );

  const login = useCallback(
    async (email: string, password: string): Promise<UserProfile> => {
      let firebaseIdToken: string | undefined;

      if (authProvider === "firebase" && isFirebaseClientConfigured()) {
        const fbAuth = await getFirebaseBrowserAuth();
        if (fbAuth) {
          const { signInWithEmailAndPassword } = await import("firebase/auth");
          const cred = await signInWithEmailAndPassword(
            fbAuth,
            email.trim(),
            password
          );
          firebaseIdToken = await cred.user.getIdToken();
        }
      }

      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          ...(firebaseIdToken ? { firebaseIdToken } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Invalid credentials.");
      }
      setUser(data.user);
      return data.user as UserProfile;
    },
    [authProvider]
  );

  const logout = useCallback(async () => {
    const res = await fetch("/api/auth/logout", { method: "POST" });
    if (!res.ok) throw new Error("Sign-out failed. Please try again.");
    clearSignedOutState();
    channelRef.current?.postMessage("signed-out");
    if (authProvider === "firebase" && isFirebaseClientConfigured()) {
      const fbAuth = await getFirebaseBrowserAuth().catch(() => null);
      if (fbAuth) {
        const { signOut } = await import("firebase/auth");
        await signOut(fbAuth).catch(() => {});
      }
    }
  }, [authProvider, clearSignedOutState]);

  const updateProfile = useCallback(
    async (
      updates: Partial<
        Pick<
          UserProfile,
          | "fullName"
          | "institution"
          | "academicLevel"
          | "department"
          | "specialization"
          | "shareProgressWithClassrooms"
        >
      >
    ): Promise<UserProfile> => {
      const res = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Failed to save profile.");
      }
      setUser(data.user);
      return data.user as UserProfile;
    },
    []
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      authLoading,
      authProvider,
      emailDeliveryConfigured,
      refreshUser,
      signup,
      login,
      logout,
      updateProfile,
    }),
    [
      user,
      authLoading,
      authProvider,
      emailDeliveryConfigured,
      refreshUser,
      signup,
      login,
      logout,
      updateProfile,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
