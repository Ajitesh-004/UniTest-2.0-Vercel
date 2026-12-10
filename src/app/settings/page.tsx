"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  HelpCircle,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Monitor,
  Moon,
  Shield,
  Sun,
  Trash2,
  UserCircle2,
} from "lucide-react";
import { APP_CONFIG } from "@/config";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { AppShell } from "@/components/layout/AppShell";
import { useAuth } from "@/components/providers/AuthProvider";
import {
  useTheme,
  type ThemePreference,
} from "@/components/providers/ThemeProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import { PwaInstallAction } from "@/components/pwa/PwaProvider";
import { Button, Card } from "@/components/ui/Primitives";
import { launchPolicyVersion, operatorEmail } from "@/lib/launch-policy";
import { cn } from "@/lib/utils";

const FAQ_ITEMS = [
  {
    q: "How does UniTest calculate my concept mastery score?",
    a: "Mastery scores are bounded from 0% to 100% and weight question difficulty, Bloom's Taxonomy cognitive level, and recent attempts. Concepts you have not attempted yet remain marked as Unassessed rather than 0%.",
  },
  {
    q: "What can my classroom teacher see when I join a classroom?",
    a: "Your teacher can see your name on the roster. If you approve sharing, they can see titles, completion dates and scores for assessments you start for that classroom. Tutor conversations, private practice and overall mastery stay private.",
  },
  {
    q: "Can I attach handwritten work or diagrams during an assessment?",
    a: "Yes. Short-answer, long-answer, and application questions accept clear PNG, JPEG, or WebP images alongside or instead of typed explanations. The assessment shows the per-image limit and checks the combined submission size.",
  },
  {
    q: "How do assessment retakes work?",
    a: "Completed attempts are locked to preserve your grading history. Clicking Retake starts a separate numbered attempt so you can track improvement over time.",
  },
];

const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL?.trim() || operatorEmail;

export default function SettingsPage() {
  const router = useRouter();
  const { toast } = useToast();
  const { preference, setTheme } = useTheme();
  const { user, logout, refreshUser } = useAuth();
  const [confirmAdult, setConfirmAdult] = useState(false);
  const [acceptPolicies, setAcceptPolicies] = useState(false);
  const [savingEligibility, setSavingEligibility] = useState(false);
  const [eligibilityError, setEligibilityError] = useState("");
  const { clearLocalWorkspace } = useWorkspace();

  // Password update state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [changingPw, setChangingPw] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);


  // FAQ accordion state
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  // Danger zone confirmation state
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [clearing, setClearing] = useState(false);

  const appearanceOptions: {
    id: ThemePreference;
    label: string;
    description: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    {
      id: "light",
      label: "Light",
      description: "Clean high-contrast daylight interface",
      icon: Sun,
    },
    {
      id: "dark",
      label: "Dark",
      description: "Low-glare dark workspace for extended study",
      icon: Moon,
    },
    {
      id: "system",
      label: "System Default",
      description: "Automatically match your device appearance",
      icon: Monitor,
    },
  ];

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (changingPw) return;
    setPwError(null);

    if (!currentPassword) {
      setPwError("Enter your current password.");
      return;
    }
    if (
      newPassword.length < 8 ||
      !/[A-Za-z]/.test(newPassword) ||
      !/\d/.test(newPassword)
    ) {
      setPwError(
        "New password must be at least 8 characters with a letter and a number."
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError("New password and confirmation do not match.");
      return;
    }

    setChangingPw(true);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not update password.");

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast({
        title: "Password updated",
        description: "Your password was changed and other active sessions were signed out.",
        variant: "success",
      });
    } catch (err) {
      setPwError(err instanceof Error ? err.message : "Password update failed.");
    } finally {
      setChangingPw(false);
    }
  };

  const handleConfirmedDataClear = async () => {
    if (confirmText.trim().toUpperCase() !== "CLEAR" || clearing) return;
    setClearing(true);
    try {
      await clearLocalWorkspace();
      setShowClearConfirm(false);
      setConfirmText("");
      toast({
        title: "Workspace data cleared",
        description:
          "Your personal assessments, results, mastery profile, tutor history, and saved papers were removed.",
        variant: "info",
      });
    } catch (err) {
      toast({
        title: "Could not clear workspace data",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "error",
      });
    } finally {
      setClearing(false);
    }
  };

  return (
    <AppShell
      title="Settings"
      subtitle="Customize your appearance, manage account security, and control your data preferences"
    >
      <div className="mx-auto max-w-4xl space-y-6">
        {/* 1. Appearance */}
        <Card className="p-6">
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Appearance
          </h2>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Choose how UniTest looks across your workspace and assessments.
          </p>

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {appearanceOptions.map((opt) => {
              const Icon = opt.icon;
              const selected = preference === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTheme(opt.id)}
                  aria-pressed={selected}
                  className={cn(
                    "flex flex-col items-start rounded-xl border p-4 text-left transition-all",
                    selected
                      ? "border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-950/50"
                      : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
                  )}
                >
                  <div className="flex w-full items-center justify-between">
                    <Icon
                      className={cn(
                        "h-4 w-4",
                        selected
                          ? "text-indigo-600 dark:text-indigo-400"
                          : "text-slate-500 dark:text-slate-400"
                      )}
                    />
                    {selected && (
                      <CheckCircle2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                    )}
                  </div>
                  <div className="mt-2.5 text-sm font-semibold text-slate-900 dark:text-white">
                    {opt.label}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                    {opt.description}
                  </p>
                </button>
              );
            })}
          </div>
        </Card>

        {/* 2. Account & Security */}
        <Card className="p-6">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Account & Security
            </h2>
          </div>

          {user ? (
            <div className="mt-4 space-y-6">
              <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/60 sm:flex-row sm:items-center">
                <div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white">
                    {user.fullName}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                    {user.email} ·{" "}
                    <span className="capitalize">{user.role}</span> Account
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {user.emailVerified ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> Email Verified
                      </span>
                    ) : (
                      <Link
                        href="/profile"
                        className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 hover:underline dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                      >
                        <Mail className="h-3 w-3" /> Email Unverified — Verify Now
                      </Link>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Link href="/profile">
                    <Button variant="outline" size="sm">
                      <UserCircle2 className="h-3.5 w-3.5" />
                      <span>Manage Account</span>
                    </Button>
                  </Link>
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
                </div>
              </div>

              <form
                onSubmit={handlePasswordChange}
                noValidate
                className="space-y-4 border-t border-slate-200 pt-5 dark:border-slate-800"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Change Password
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowPasswords((s) => !s)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                  >
                    {showPasswords ? (
                      <>
                        <EyeOff className="h-3.5 w-3.5" /> Hide
                      </>
                    ) : (
                      <>
                        <Eye className="h-3.5 w-3.5" /> Show
                      </>
                    )}
                  </button>
                </div>

                {pwError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{pwError}</span>
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor="settings-cur-pw"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Current Password
                    </label>
                    <input
                      id="settings-cur-pw"
                      type={showPasswords ? "text" : "password"}
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="settings-new-pw"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      New Password
                    </label>
                    <input
                      id="settings-new-pw"
                      type={showPasswords ? "text" : "password"}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="settings-conf-pw"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                    >
                      Confirm New Password
                    </label>
                    <input
                      id="settings-conf-pw"
                      type={showPasswords ? "text" : "password"}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={changingPw}
                >
                  {changingPw ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : null}
                  <span>Update Password</span>
                </Button>
              </form>
            </div>
          ) : (
            <div className="mt-4 flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/60 sm:flex-row sm:items-center">
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-white">
                  You are currently using Guest Mode
                </div>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                  Sign in or create an account to sync your progress across devices and manage account security.
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Link href="/login">
                  <Button variant="primary" size="sm">
                    Sign In
                  </Button>
                </Link>
                <Link href="/signup">
                  <Button variant="outline" size="sm">
                    Create Account
                  </Button>
                </Link>
              </div>
            </div>
          )}
        </Card>

        {/* 3. Privacy & Data */}
        <Card className="p-6">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-teal-600 dark:text-teal-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Privacy & Data
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Control how your learning progress is shared with classrooms and manage your personal workspace data.
          </p>

          <div className="mt-4 space-y-4">
            {user && (
              <div className="space-y-2 text-sm text-slate-700 dark:text-slate-300">
                {user.launchEligibility?.policyVersion === launchPolicyVersion ? (
                  <p>Your adult eligibility and policy acknowledgment are recorded.</p>
                ) : !user.emailVerified ? <p>Verify your email to record your adult eligibility and policy acknowledgment.</p> : (
                  <>
                    <label className="flex items-start gap-2">
                      <input type="checkbox" className="mt-1" checked={confirmAdult} onChange={event => setConfirmAdult(event.target.checked)} />
                      <span>I confirm that I am at least 18 years old.</span>
                    </label>
                    <label className="flex items-start gap-2">
                      <input type="checkbox" className="mt-1" checked={acceptPolicies} onChange={event => setAcceptPolicies(event.target.checked)} />
                      <span>I agree to the <Link href="/terms" className="underline">Terms of Use</Link> and acknowledge the <Link href="/privacy" className="underline">Privacy Policy</Link>.</span>
                    </label>
                    <Button type="button" size="sm" disabled={!confirmAdult || !acceptPolicies || savingEligibility} onClick={async () => {
                      setSavingEligibility(true);
                      setEligibilityError("");
                      try {
                        const response = await fetch("/api/auth/eligibility", {
                          method: "POST", headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ adultConfirmed: confirmAdult, acceptedPolicyVersion: launchPolicyVersion }),
                        });
                        if (!response.ok) throw new Error((await response.json()).error);
                        const updated = await refreshUser();
                        if (updated?.launchEligibility?.policyVersion !== launchPolicyVersion) throw new Error("Acknowledgment saved. Reload Settings to confirm it.");
                      } catch (error) {
                        setEligibilityError(error instanceof Error ? error.message : "Could not save your acknowledgment.");
                      } finally {
                        setSavingEligibility(false);
                      }
                    }}>Save acknowledgment</Button>
                    {eligibilityError && <p role="alert" className="text-rose-700 dark:text-rose-300">{eligibilityError}</p>}
                  </>
                )}
              </div>
            )}
            <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
              {user?.role === "teacher" ? (
                <p>
                  Classroom analytics only include assessment results from students currently enrolled in your classrooms who have enabled classroom progress sharing.
                </p>
              ) : (
                <p>
                  You can grant or withdraw consent for each classroom, or leave it from{" "}
                  <Link
                    href="/classrooms"
                    className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    My Classrooms
                  </Link>
                  . Withdrawing consent or leaving revokes teacher access to your shared progress.
                </p>
              )}
            </div>
          </div>
        </Card>

        {/* 4. Help & Support */}
        <Card className="p-6">
          <div className="flex items-center gap-2">
            <HelpCircle className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Help & Support
            </h2>
          </div>

          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
            <UniTestLogo size="sm" showTagline />
            <p className="mt-2.5">
              {APP_CONFIG.name} supports adaptive diagnostic assessments, rubric-aligned evaluation, concept-level mastery tracking, personalized revision roadmaps, and educator question paper authoring.
            </p>
          </div>

          <PwaInstallAction variant="settings" className="mt-4" />

          <div className="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {FAQ_ITEMS.map((item, idx) => {
              const isOpen = openFaqIdx === idx;
              return (
                <div key={item.q} className="p-3.5">
                  <button
                    type="button"
                    onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                    className="flex w-full items-center justify-between gap-3 text-left text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    <span>{item.q}</span>
                    {isOpen ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                  </button>
                  {isOpen && (
                    <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                      {item.a}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
            <span>
              Encountered an unexpected grading or display issue? Include the assessment title and question number when reporting it to your course administrator.
            </span>
            {SUPPORT_EMAIL && (
              <a
                href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(
                  "UniTest Support Request"
                )}`}
                className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
              >
                Contact Support ({SUPPORT_EMAIL})
              </a>
            )}
          </div>
        </Card>

        {/* 5. Danger Zone */}
        <Card className="border-rose-200/80 p-6 dark:border-rose-900/60">
          <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400">
            <AlertTriangle className="h-4 w-4" />
            <h2 className="text-base font-bold">Danger Zone</h2>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Clearing your workspace permanently deletes practice assessments, attempts and results, including shared practice records. It also deletes mastery records, revision plans, AI Tutor conversations, and editable question papers.
          </p>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
            Published examination snapshots, submissions, grades, attachments, and integrity records are retained. Your login, classroom enrollments, and sharing permissions stay active. Account-level data requests are handled separately.
          </p>
          {user?.role === "student" && <p className="mt-2 text-sm">
            <Link className="underline" href="/classrooms">Classroom sharing settings</Link>
            {" · "}<Link className="underline" href="/dashboard#assigned-assessments-heading">Assigned Assessments on the dashboard</Link>
            {" lists examination history and assignment sharing when examinations are available."}
          </p>}

          {!showClearConfirm ? (
            <div className="mt-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowClearConfirm(true)}
                className="border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear Workspace Data...</span>
              </Button>
            </div>
          ) : (
            <div className="mt-4 space-y-3 rounded-xl border border-rose-200 bg-rose-50/60 p-4 dark:border-rose-900/70 dark:bg-rose-950/30">
              <label
                htmlFor="confirm-clear-input"
                className="block text-xs font-semibold text-rose-900 dark:text-rose-200"
              >
                Enter <span className="font-mono font-bold">CLEAR</span> to confirm deletion of your personal workspace data.
              </label>
              <input
                id="confirm-clear-input"
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                autoComplete="off"
                className="w-full max-w-xs rounded-lg border border-rose-300 bg-white px-3 py-1.5 font-mono text-xs uppercase text-slate-900 dark:border-rose-800 dark:bg-slate-950 dark:text-white"
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={
                    confirmText.trim().toUpperCase() !== "CLEAR" || clearing
                  }
                  onClick={handleConfirmedDataClear}
                >
                  {clearing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  <span>Confirm Clear Data</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setShowClearConfirm(false);
                    setConfirmText("");
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
