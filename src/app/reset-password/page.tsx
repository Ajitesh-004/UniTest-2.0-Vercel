"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  ShieldAlert,
} from "lucide-react";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { Button, Card, Skeleton } from "@/components/ui/Primitives";

function ResetPasswordContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const email = searchParams.get("email")?.trim() ?? "";
  const token = searchParams.get("token")?.trim() ?? "";

  const [checkingLink, setCheckingLink] = useState(true);
  const [linkValid, setLinkValid] = useState(false);
  const [linkCheckFailed, setLinkCheckFailed] = useState(false);

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!email || !token) {
      setLinkValid(false);
      setCheckingLink(false);
      return;
    }

    const request = new AbortController();
    fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      signal: request.signal,
      body: JSON.stringify({ action: "validate", email, token }),
    })
      .then((res) => {
        if (res.status === 429 || res.status >= 500) throw new Error("Recovery link check unavailable");
        return res.json();
      })
      .then((data) => {
        if (active) {
          setLinkValid(Boolean(data?.valid));
        }
      })
      .catch(() => {
        if (active) {
          setLinkValid(false);
          setLinkCheckFailed(true);
        }
      })
      .finally(() => {
        if (active) setCheckingLink(false);
      });

    return () => {
      active = false;
      request.abort();
    };
  }, [email, token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setError(null);

    if (
      newPassword.length < 8 ||
      !/[A-Za-z]/.test(newPassword) ||
      !/\d/.test(newPassword)
    ) {
      setError(
        "Password must be at least 8 characters long and include a letter and a number."
      );
      return;
    }

    if (newPassword !== confirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, token, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data?.code === "INVALID_RESET_TOKEN") {
          setLinkValid(false);
        }
        throw new Error(data?.error || "Password reset failed.");
      }
      setDone(true);
      setTimeout(() => router.push("/login"), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Password reset failed.");
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12 dark:bg-navy-950 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center">
          <Link href="/" title="Return to UniTest Home">
            <UniTestLogo size="lg" showTagline />
          </Link>
        </div>
        <h1 className="mt-6 text-center text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Choose a new password
        </h1>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <Card className="p-6 sm:p-8">
          {checkingLink ? (
            <div className="space-y-3 py-4 text-center">
              <Loader2 className="mx-auto h-7 w-7 animate-spin text-indigo-600 dark:text-indigo-400" />
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Verifying your recovery link...
              </p>
            </div>
          ) : done ? (
            <div className="space-y-3 text-center">
              <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-500" />
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Password updated
              </h2>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                Your password has been updated and all prior sessions have been
                signed out. Redirecting you to Sign In...
              </p>
              <div className="pt-2">
                <Link href="/login">
                  <Button variant="primary" className="w-full">
                    Continue to Sign In
                  </Button>
                </Link>
              </div>
            </div>
          ) : !linkValid ? (
            <div className="space-y-4 text-center">
              <ShieldAlert className="mx-auto h-10 w-10 text-amber-500" />
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {linkCheckFailed ? "Could not check the recovery link" : "Recovery link invalid or expired"}
              </h2>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                {linkCheckFailed
                  ? "Reload this page in a moment to try the link again."
                  : "This password reset link may have expired, already been used, or been opened incompletely. Please request a fresh recovery email."}
              </p>
              <div className="space-y-2 pt-2">
                <Link href="/forgot-password" className="block">
                  <Button variant="primary" className="w-full">
                    Request a New Recovery Link
                  </Button>
                </Link>
                <Link href="/login" className="block">
                  <Button variant="ghost" className="w-full">
                    Return to Sign In
                  </Button>
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="reset-new-pw"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  New Password <span className="text-rose-500">*</span>
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="reset-new-pw"
                    name="new-password"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pr-10 pl-3.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    className="absolute inset-y-0 right-0 flex items-center pr-3 text-slate-400 hover:text-slate-600"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Minimum 8 characters with at least one letter and one number.
                </p>
              </div>

              <div>
                <label
                  htmlFor="reset-confirm-pw"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Confirm New Password <span className="text-rose-500">*</span>
                </label>
                <input
                  id="reset-confirm-pw"
                  name="confirm-password"
                  type={showPassword ? "text" : "password"}
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>

              <Button
                type="submit"
                variant="primary"
                size="lg"
                disabled={loading}
                className="w-full"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <span>Update Password</span>
                )}
              </Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 dark:bg-navy-950">
          <Skeleton className="h-80 w-full max-w-md" />
        </div>
      }
    >
      <ResetPasswordContent />
    </Suspense>
  );
}
