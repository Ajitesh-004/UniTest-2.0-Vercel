"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  GraduationCap,
  Loader2,
  LogOut,
  Mail,
  Save,
  School,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/components/providers/AuthProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { Button, Card, Skeleton } from "@/components/ui/Primitives";

export default function UserProfilePage() {
  const router = useRouter();
  const { toast } = useToast();
  const {
    user,
    authLoading,
    emailDeliveryConfigured,
    refreshUser,
    updateProfile,
    logout,
  } = useAuth();

  const [fullName, setFullName] = useState("");
  const [institution, setInstitution] = useState("");
  const [academicLevel, setAcademicLevel] = useState("");
  const [department, setDepartment] = useState("");
  const [specialization, setSpecialization] = useState("");
  const [shareProgress, setShareProgress] = useState(true);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);

  // Email verification state
  const [emailCode, setEmailCode] = useState("");
  const [verifyingEmail, setVerifyingEmail] = useState(false);
  const [resendingEmail, setResendingEmail] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [emailVerifyError, setEmailVerifyError] = useState<string | null>(null);
  const [lastDispatchedNotice, setLastDispatchedNotice] = useState<string | null>(
    null
  );

  // Separate Educator authorization state
  const [approvalCode, setApprovalCode] = useState("");
  const [approvingTeacher, setApprovingTeacher] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setFullName(user.fullName);
    setInstitution(user.institution || "");
    setAcademicLevel(user.academicLevel || "");
    setDepartment(user.department || "");
    setSpecialization(user.specialization || "");
    setShareProgress(user.shareProgressWithClassrooms);
  }, [user]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const id = setInterval(() => {
      setResendCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [resendCooldown]);

  if (authLoading) {
    return (
      <AppShell title="Account Profile">
        <Skeleton className="h-72 w-full" />
      </AppShell>
    );
  }

  if (!user) {
    return (
      <AppShell
        title="Account Profile"
        subtitle="Sign in to manage your academic profile and classroom permissions"
      >
        <Card className="p-10 text-center">
          <div className="mb-3 flex justify-center">
            <UniTestLogo showWordmark={false} size="md" />
          </div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
            You are browsing in Guest Mode
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600 dark:text-slate-400">
            Sign in or create an account to save your assessments, mastery progress,
            and classroom enrollments across sessions and devices.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Link href="/login">
              <Button variant="primary">Sign In</Button>
            </Link>
            <Link href="/signup">
              <Button variant="outline">Create Account</Button>
            </Link>
          </div>
        </Card>
      </AppShell>
    );
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (fullName.trim().length < 2) {
      setNameError("Enter your full name (at least 2 characters).");
      return;
    }
    setNameError(null);
    setSaving(true);
    try {
      await updateProfile({
        fullName: fullName.trim(),
        institution: institution.trim(),
        academicLevel: academicLevel.trim(),
        department: department.trim(),
        specialization: specialization.trim(),
        shareProgressWithClassrooms: shareProgress,
      });
      toast({
        title: "Profile saved",
        description: "Your account details have been updated.",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Update failed",
        description: err instanceof Error ? err.message : "Try again.",
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyEmailCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifyingEmail) return;
    const cleanCode = emailCode.trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      setEmailVerifyError("Enter the 6-digit verification code sent to your email.");
      return;
    }
    setEmailVerifyError(null);
    setVerifyingEmail(true);
    try {
      const res = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify_code", code: cleanCode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Email verification failed.");
      await refreshUser();
      setEmailCode("");
      toast({
        title: "Email verified",
        description: "Your email address ownership has been confirmed.",
        variant: "success",
      });
    } catch (err) {
      setEmailVerifyError(
        err instanceof Error ? err.message : "Invalid verification code."
      );
    } finally {
      setVerifyingEmail(false);
    }
  };

  const handleResendEmail = async () => {
    if (resendingEmail || resendCooldown > 0) return;
    setEmailVerifyError(null);
    setResendingEmail(true);
    try {
      const res = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resend" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not send verification email.");
      if (data.emailDeliveryConfigured && data.emailSent === false) {
        throw new Error(
          "Email service could not deliver the verification message. Please try again."
        );
      }
      setResendCooldown(
        typeof data.cooldownSeconds === "number" ? data.cooldownSeconds : 60
      );
      const sentTime = new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
      setLastDispatchedNotice(
        `Verification email sent to ${user.email} at ${sentTime}. If you do not see it in your Primary inbox within a minute, please check your Spam or Promotions folder.`
      );
      toast({
        title: "Verification email sent",
        description: `Sent a fresh 6-digit code to ${user.email} (check Spam if not in Primary).`,
        variant: "success",
      });
    } catch (err) {
      setEmailVerifyError(
        err instanceof Error ? err.message : "Unable to send verification email."
      );
    } finally {
      setResendingEmail(false);
    }
  };

  const handleApproveTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (approvingTeacher) return;
    if (!approvalCode.trim()) {
      setApprovalError("Enter your institutional educator approval code.");
      return;
    }
    setApprovalError(null);
    setApprovingTeacher(true);
    try {
      const res = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve_teacher",
          approvalCode: approvalCode.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Educator approval failed.");
      await refreshUser();
      setApprovalCode("");
      toast({
        title: "Educator account authorized",
        description: "Classroom creation and student analytics are now unlocked.",
        variant: "success",
      });
    } catch (err) {
      setApprovalError(
        err instanceof Error ? err.message : "Invalid approval code."
      );
    } finally {
      setApprovingTeacher(false);
    }
  };

  return (
    <AppShell
      title="Account Profile"
      subtitle="Manage your academic profile, email verification, and classroom permissions"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            try {
              await logout();
              toast({ title: "Signed out", variant: "info" });
              router.replace("/login");
            } catch {
              toast({ title: "Could not sign out", description: "Please try again.", variant: "error" });
            }
          }}
        >
          <LogOut className="h-3.5 w-3.5" />
          <span>Sign Out</span>
        </Button>
      }
    >
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <Card className="p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 dark:text-indigo-400">
                  {user.role === "teacher" ? (
                    <School className="h-5 w-5" />
                  ) : (
                    <GraduationCap className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {user.fullName}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {user.email} ·{" "}
                    <span className="font-semibold capitalize">{user.role}</span>{" "}
                    Account
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {user.emailVerified ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Email Verified
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                    <Mail className="h-3.5 w-3.5" /> Email Unverified
                  </span>
                )}

                {user.role === "teacher" &&
                  (user.teacherVerified ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-700 dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-300">
                      <ShieldCheck className="h-3.5 w-3.5" /> Authorized Educator
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      <ShieldAlert className="h-3.5 w-3.5" /> Educator Approval Pending
                    </span>
                  ))}
              </div>
            </div>

            <form onSubmit={handleSaveProfile} noValidate className="mt-5 space-y-4">
              <div>
                <label
                  htmlFor="profile-fullname"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Full Name <span className="text-rose-500">*</span>
                </label>
                <input
                  id="profile-fullname"
                  name="name"
                  type="text"
                  required
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => {
                    setFullName(e.target.value);
                    if (nameError) setNameError(null);
                  }}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                {nameError && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {nameError}
                  </p>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="profile-institution"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Institution <span className="font-normal text-slate-400">(Optional)</span>
                  </label>
                  <input
                    id="profile-institution"
                    name="organization"
                    type="text"
                    autoComplete="organization"
                    value={institution}
                    onChange={(e) => setInstitution(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>

                <div>
                  <label
                    htmlFor="profile-department"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Department <span className="font-normal text-slate-400">(Optional)</span>
                  </label>
                  <input
                    id="profile-department"
                    type="text"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
              </div>

              {user.role === "student" ? (
                <div>
                  <label
                    htmlFor="profile-level"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Academic Level{" "}
                    <span className="font-normal text-slate-400">(Optional)</span>
                  </label>
                  <select
                    id="profile-level"
                    value={academicLevel}
                    onChange={(e) => setAcademicLevel(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  >
                    <option value="">Not specified</option>
                    <option value="Middle School">Middle School</option>
                    <option value="High School">High School</option>
                    <option value="Undergraduate">Undergraduate</option>
                    <option value="Graduate">Graduate</option>
                  </select>
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="profile-specialization"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Subject Specialization{" "}
                    <span className="font-normal text-slate-400">(Optional)</span>
                  </label>
                  <input
                    id="profile-specialization"
                    type="text"
                    value={specialization}
                    onChange={(e) => setSpecialization(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
              )}

              {user.role === "student" && (
                <label className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                  <input
                    type="checkbox"
                    checked={shareProgress}
                    onChange={(e) => setShareProgress(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-indigo-600"
                  />
                  <div>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      Share completed assessment scores & topic mastery with joined classrooms
                    </span>
                    <p className="mt-0.5 text-slate-600 dark:text-slate-400">
                      Uncheck to keep new self-practice assessments private. Your AI Learning Tutor conversations are always private.
                    </p>
                  </div>
                </label>
              )}

              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                <span>Save Profile</span>
              </Button>
            </form>
          </Card>
        </div>

        {/* Right Column: Email Ownership Verification & Separate Educator Authorization */}
        <div className="space-y-6 lg:col-span-5">
          {!user.emailVerified && (
            <Card className="border-amber-200 bg-amber-50/40 p-6 dark:border-amber-800/70 dark:bg-amber-950/20">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Verify Your Email Address
                </h2>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                Send a 6-digit single-use verification code to{" "}
                <strong>{user.email}</strong> and enter it below to confirm your
                email address. Codes expire after 15 minutes.
              </p>

              <div className="mt-3">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={resendingEmail || resendCooldown > 0}
                  onClick={handleResendEmail}
                >
                  {resendingEmail ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Mail className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {resendCooldown > 0
                      ? `Resend Verification Email (${resendCooldown}s)`
                      : lastDispatchedNotice
                      ? "Resend Verification Email"
                      : "Send Verification Email"}
                  </span>
                </Button>
              </div>

              {lastDispatchedNotice && (
                <div
                  role="status"
                  className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/90 p-2.5 text-xs leading-relaxed text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
                >
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>{lastDispatchedNotice}</span>
                </div>
              )}

              {!emailDeliveryConfigured && (
                <div className="mt-3 rounded-lg border border-amber-300/80 bg-amber-100/60 p-2.5 text-[11px] leading-relaxed text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
                  Outbound email delivery is awaiting SMTP or Resend configuration
                  by the administrator.
                </div>
              )}

              {emailVerifyError && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{emailVerifyError}</span>
                </div>
              )}

              <form
                onSubmit={handleVerifyEmailCode}
                noValidate
                className="mt-4 space-y-3 border-t border-amber-200/70 pt-3.5 dark:border-amber-800/50"
              >
                <div>
                  <label
                    htmlFor="verify-email-code"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Enter 6-Digit Verification Code
                  </label>
                  <input
                    id="verify-email-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    autoComplete="one-time-code"
                    value={emailCode}
                    onChange={(e) =>
                      setEmailCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm tracking-widest text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    disabled={verifyingEmail || emailCode.trim().length !== 6}
                  >
                    {verifyingEmail ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    <span>Confirm 6-Digit Code</span>
                  </Button>
                </div>
              </form>
            </Card>
          )}

          {user.role === "teacher" && !user.teacherVerified && (
            <Card className="border-teal-200 bg-teal-50/40 p-6 dark:border-teal-800/70 dark:bg-teal-950/20">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Educator Classroom Authorization
                </h2>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                To protect student academic privacy, email verification alone does
                not grant access to student records. Enter your institutional
                educator approval code to unlock classroom creation and enrolled
                student analytics.
              </p>

              {approvalError && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{approvalError}</span>
                </div>
              )}

              <form onSubmit={handleApproveTeacher} noValidate className="mt-4 space-y-3">
                <div>
                  <label
                    htmlFor="educator-approval-code"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Institutional Approval Code
                  </label>
                  <input
                    id="educator-approval-code"
                    type="password"
                    autoComplete="off"
                    value={approvalCode}
                    onChange={(e) => setApprovalCode(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </div>
                <Button
                  type="submit"
                  variant="teal"
                  size="sm"
                  disabled={approvingTeacher}
                >
                  {approvingTeacher ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  <span>Authorize Educator Access</span>
                </Button>
              </form>
            </Card>
          )}

          <Card className="p-6">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              {user.role === "teacher"
                ? "Classroom & Student Management"
                : "Your Enrolled Classrooms"}
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              {user.role === "teacher"
                ? "Create classrooms, share enrollment codes, and monitor authorized student assessment progress."
                : "Join a teacher's classroom using an enrollment code or manage which teachers can view your shared progress."}
            </p>
            <div className="mt-4">
              <Link
                href={
                  user.role === "teacher" ? "/educator/classrooms" : "/classrooms"
                }
              >
                <Button variant="outline" size="sm">
                  Open Classrooms
                </Button>
              </Link>
            </div>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
