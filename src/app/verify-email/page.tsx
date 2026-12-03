"use client";

import React, { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, Loader2, ShieldAlert } from "lucide-react";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { useAuth } from "@/components/providers/AuthProvider";
import { Button, Card, Skeleton } from "@/components/ui/Primitives";

function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const { user, refreshUser } = useAuth();

  const email = searchParams.get("email")?.trim() ?? "";
  const token = searchParams.get("token")?.trim() ?? "";

  const [status, setStatus] = useState<"verifying" | "verified" | "failed">(
    email && token ? "verifying" : "failed"
  );
  const [message, setMessage] = useState<string>("");
  const startedRef = useRef(false);

  useEffect(() => {
    if (!email || !token || startedRef.current) return;
    startedRef.current = true;

    fetch("/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "verify_link",
        email,
        token,
      }),
    })
      .then((res) => res.json().then((d) => ({ ok: res.ok, d })))
      .then(async ({ ok, d }) => {
        if (ok) {
          await refreshUser();
          setStatus("verified");
        } else {
          setStatus("failed");
          setMessage(
            d?.error ||
              "This verification link is invalid or has expired. Request a new email from your Account Profile."
          );
        }
      })
      .catch(() => {
        setStatus("failed");
        setMessage("Unable to verify your email link right now. Please try again.");
      });
  }, [email, token, refreshUser]);

  const destinationHref = user
    ? user.role === "teacher"
      ? "/educator"
      : "/dashboard"
    : "/login";

  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12 dark:bg-navy-950 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center">
          <Link href="/" title="Return to UniTest Home">
            <UniTestLogo size="lg" showTagline />
          </Link>
        </div>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <Card className="p-6 text-center sm:p-8">
          {status === "verifying" ? (
            <div className="space-y-3 py-4">
              <Loader2 className="mx-auto h-8 w-8 animate-spin text-indigo-600 dark:text-indigo-400" />
              <h1 className="text-base font-bold text-slate-900 dark:text-white">
                Verifying your email address...
              </h1>
            </div>
          ) : status === "verified" ? (
            <div className="space-y-4">
              <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-500" />
              <h1 className="text-lg font-bold text-slate-900 dark:text-white">
                Email address verified
              </h1>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                Your email ownership has been confirmed.
              </p>
              <div className="pt-2">
                <Link href={destinationHref}>
                  <Button variant="primary" className="w-full">
                    {user ? "Continue to Workspace" : "Continue to Sign In"}
                  </Button>
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <ShieldAlert className="mx-auto h-10 w-10 text-amber-500" />
              <h1 className="text-lg font-bold text-slate-900 dark:text-white">
                Verification link unavailable
              </h1>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                {message ||
                  "This verification link is incomplete, expired, or has already been used."}
              </p>
              <div className="space-y-2 pt-2">
                <Link href={user ? "/profile" : "/login"} className="block">
                  <Button variant="primary" className="w-full">
                    {user ? "Open Account Profile" : "Sign In to Request New Code"}
                  </Button>
                </Link>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-50 dark:bg-navy-950">
          <Skeleton className="h-64 w-full max-w-md" />
        </div>
      }
    >
      <VerifyEmailContent />
    </Suspense>
  );
}
