"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, Loader2, Mail } from "lucide-react";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { useAuth } from "@/components/providers/AuthProvider";
import {
  getFirebaseBrowserAuth,
  isFirebaseClientConfigured,
} from "@/lib/auth/firebase-client";
import { Button, Card } from "@/components/ui/Primitives";

export default function ForgotPasswordPage() {
  const { authProvider } = useAuth();
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [cooldown]);

  const sendRecoveryRequest = async () => {
    setError(null);
    const trimmed = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setFieldError("Enter a valid email address.");
      return;
    }
    setFieldError(null);
    setLoading(true);

    try {
      if (authProvider === "firebase" && isFirebaseClientConfigured()) {
        const fbAuth = await getFirebaseBrowserAuth();
        if (fbAuth) {
          const { sendPasswordResetEmail } = await import("firebase/auth");
          await sendPasswordResetEmail(fbAuth, trimmed);
          setSubmitted(true);
          setCooldown(60);
          return;
        }
      }

      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Request failed.");

      setSubmitted(true);
      setCooldown(
        typeof data.cooldownSeconds === "number" ? data.cooldownSeconds : 60
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to process password recovery request."
      );
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || cooldown > 0) return;
    await sendRecoveryRequest();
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
          Reset your password
        </h1>
        <p className="mt-1.5 text-center text-xs text-slate-600 dark:text-slate-400">
          Enter your registered email address to receive a single-use recovery link
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <Card className="p-6 sm:p-8">
          {submitted ? (
            <div className="space-y-4 text-center">
              <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-500" />
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Check your email
              </h2>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                If an account is registered for{" "}
                <strong className="text-slate-900 dark:text-white">
                  {email.trim()}
                </strong>
                , we have sent a password recovery link. For your security, the
                link expires in 30 minutes and can only be used once.
              </p>
              <p className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                Don&apos;t see the message in your Primary inbox within a minute?
                Please check your <strong>Spam</strong> or <strong>Promotions</strong>{" "}
                folder for an email from <strong>UniTest</strong>.
              </p>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-left text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-2.5 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={loading || cooldown > 0}
                  onClick={sendRecoveryRequest}
                  className="w-full"
                >
                  {loading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Mail className="h-4 w-4" />
                  )}
                  <span>
                    {cooldown > 0
                      ? `Resend Recovery Link (${cooldown}s)`
                      : "Resend Recovery Link"}
                  </span>
                </Button>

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
                  htmlFor="reset-email"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Registered Email Address <span className="text-rose-500">*</span>
                </label>
                <input
                  id="reset-email"
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldError) setFieldError(null);
                  }}
                  aria-invalid={Boolean(fieldError)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                {fieldError && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {fieldError}
                  </p>
                )}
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
                  <span>Send Recovery Link</span>
                )}
              </Button>

              <div className="border-t border-slate-200 pt-4 text-center text-xs dark:border-slate-800">
                <Link
                  href="/login"
                  className="font-medium text-slate-600 hover:underline dark:text-slate-400"
                >
                  Back to Sign In
                </Link>
              </div>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
