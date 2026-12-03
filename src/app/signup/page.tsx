"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  GraduationCap,
  Loader2,
  School,
} from "lucide-react";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { useAuth } from "@/components/providers/AuthProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { Button, Card } from "@/components/ui/Primitives";
import type { AccountRole } from "@/lib/schemas";
import { cn } from "@/lib/utils";

interface FieldErrors {
  fullName?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

export default function SignupPage() {
  const router = useRouter();
  const { signup } = useAuth();
  const { toast } = useToast();

  const [role, setRole] = useState<AccountRole>("student");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [showOptional, setShowOptional] = useState(false);
  const [institution, setInstitution] = useState("");
  const [academicLevel, setAcademicLevel] = useState("");
  const [department, setDepartment] = useState("");
  const [specialization, setSpecialization] = useState("");
  const [teacherApprovalCode, setTeacherApprovalCode] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const validateFields = (): boolean => {
    const nextErrors: FieldErrors = {};
    if (fullName.trim().length < 2) {
      nextErrors.fullName = "Enter your full name (at least 2 characters).";
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      nextErrors.email = "Enter a valid email address.";
    }
    if (
      password.length < 8 ||
      !/[A-Za-z]/.test(password) ||
      !/\d/.test(password)
    ) {
      nextErrors.password =
        "Use at least 8 characters with at least one letter and one number.";
    }
    if (password !== confirmPassword) {
      nextErrors.confirmPassword = "Password confirmation does not match.";
    }
    setFieldErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setError(null);

    if (!validateFields()) {
      return;
    }

    setLoading(true);
    try {
      const createdUser = await signup({
        fullName: fullName.trim(),
        email: email.trim(),
        password,
        role,
        teacherApprovalCode:
          role === "teacher" && teacherApprovalCode.trim()
            ? teacherApprovalCode.trim()
            : undefined,
        institution: institution.trim() || undefined,
        academicLevel:
          role === "student" && academicLevel.trim()
            ? academicLevel.trim()
            : undefined,
        department: department.trim() || undefined,
        specialization:
          role === "teacher" ? specialization.trim() || undefined : undefined,
      });

      if (createdUser._initialEmailSent === false) {
        toast({
          title: "Account created — verification email pending",
          description:
            "Open Account Profile and click Send Verification Email to receive your 6-digit code.",
          variant: "info",
        });
      } else {
        toast({
          title: "Account created — check your email",
          description:
            "Enter the 6-digit code sent to your email (check Spam/Promotions if not in Primary).",
          variant: "success",
        });
      }

      router.push(createdUser.role === "teacher" ? "/educator" : "/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create account.");
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-10 dark:bg-navy-950 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-lg">
        <div className="flex justify-center">
          <Link href="/" title="Return to UniTest Home">
            <UniTestLogo size="lg" showTagline />
          </Link>
        </div>
        <h1 className="mt-5 text-center text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Create your UniTest account
        </h1>
        <p className="mt-1 text-center text-xs text-slate-600 dark:text-slate-400">
          Select your role to open a Student or Teacher workspace
        </p>
      </div>

      <div className="mt-6 sm:mx-auto sm:w-full sm:max-w-lg">
        <Card className="p-6 sm:p-8">
          {error && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {/* Role Selection */}
            <div>
              <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Account Role <span className="text-rose-500">*</span>
              </span>
              <div className="mt-2 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setRole("student")}
                  className={cn(
                    "flex flex-col items-start rounded-xl border p-3.5 text-left transition-all",
                    role === "student"
                      ? "border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-950/50"
                      : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
                  )}
                >
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    <GraduationCap className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                    <span>Student</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                    Adaptive practice, mastery analytics, AI tutor & classrooms
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setRole("teacher")}
                  className={cn(
                    "flex flex-col items-start rounded-xl border p-3.5 text-left transition-all",
                    role === "teacher"
                      ? "border-teal-600 bg-teal-50/70 ring-2 ring-teal-500/20 dark:border-teal-400 dark:bg-teal-950/50"
                      : "border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
                  )}
                >
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    <School className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                    <span>Teacher</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-slate-600 dark:text-slate-400">
                    Question paper studio, quality audits & classroom progress
                  </p>
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="signup-name"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Full Name <span className="text-rose-500">*</span>
              </label>
              <input
                id="signup-name"
                name="name"
                type="text"
                required
                autoComplete="name"
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value);
                  if (fieldErrors.fullName) {
                    setFieldErrors((prev) => ({ ...prev, fullName: undefined }));
                  }
                }}
                aria-invalid={Boolean(fieldErrors.fullName)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
              {fieldErrors.fullName && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {fieldErrors.fullName}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="signup-email"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Email Address <span className="text-rose-500">*</span>
              </label>
              <input
                id="signup-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (fieldErrors.email) {
                    setFieldErrors((prev) => ({ ...prev, email: undefined }));
                  }
                }}
                aria-invalid={Boolean(fieldErrors.email)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
              {fieldErrors.email && (
                <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="signup-pw"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Password <span className="text-rose-500">*</span>
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="signup-pw"
                    name="new-password"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (fieldErrors.password) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          password: undefined,
                        }));
                      }
                    }}
                    aria-invalid={Boolean(fieldErrors.password)}
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pr-9 pl-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    className="absolute inset-y-0 right-0 flex items-center pr-2.5 text-slate-400 hover:text-slate-600"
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
                  Minimum 8 characters with a letter and a number.
                </p>
                {fieldErrors.password && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {fieldErrors.password}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="signup-confirm-pw"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Confirm Password <span className="text-rose-500">*</span>
                </label>
                <input
                  id="signup-confirm-pw"
                  name="confirm-password"
                  type={showPassword ? "text" : "password"}
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (fieldErrors.confirmPassword) {
                      setFieldErrors((prev) => ({
                        ...prev,
                        confirmPassword: undefined,
                      }));
                    }
                  }}
                  aria-invalid={Boolean(fieldErrors.confirmPassword)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                {fieldErrors.confirmPassword && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {fieldErrors.confirmPassword}
                  </p>
                )}
              </div>
            </div>

            {/* Optional Academic Details */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
              <button
                type="button"
                onClick={() => setShowOptional((s) => !s)}
                className="flex w-full items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                <span>
                  Additional Academic Details{" "}
                  <span className="font-normal text-slate-500">(Optional)</span>
                </span>
                {showOptional ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>

              {showOptional && (
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="signup-institution"
                      className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                    >
                      Institution <span className="text-slate-400">(Optional)</span>
                    </label>
                    <input
                      id="signup-institution"
                      name="organization"
                      type="text"
                      autoComplete="organization"
                      value={institution}
                      onChange={(e) => setInstitution(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="signup-department"
                      className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                    >
                      Department <span className="text-slate-400">(Optional)</span>
                    </label>
                    <input
                      id="signup-department"
                      type="text"
                      value={department}
                      onChange={(e) => setDepartment(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>

                  {role === "student" ? (
                    <div>
                      <label
                        htmlFor="signup-level"
                        className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                      >
                        Academic Level{" "}
                        <span className="text-slate-400">(Optional)</span>
                      </label>
                      <select
                        id="signup-level"
                        value={academicLevel}
                        onChange={(e) => setAcademicLevel(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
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
                        htmlFor="signup-specialization"
                        className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                      >
                        Subject Specialization{" "}
                        <span className="text-slate-400">(Optional)</span>
                      </label>
                      <input
                        id="signup-specialization"
                        type="text"
                        value={specialization}
                        onChange={(e) => setSpecialization(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  )}

                  {role === "teacher" && (
                    <div className="sm:col-span-2">
                      <label
                        htmlFor="signup-teacher-code"
                        className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                      >
                        Educator Approval Code{" "}
                        <span className="text-slate-400">
                          (Optional — can also be completed later in Account Profile)
                        </span>
                      </label>
                      <input
                        id="signup-teacher-code"
                        type="password"
                        autoComplete="off"
                        value={teacherApprovalCode}
                        onChange={(e) => setTeacherApprovalCode(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            <Button
              type="submit"
              variant={role === "teacher" ? "teal" : "primary"}
              size="lg"
              disabled={loading}
              className="w-full"
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <span>
                    Create {role === "teacher" ? "Teacher" : "Student"} Account
                  </span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </Button>
          </form>

          <div className="mt-6 border-t border-slate-200 pt-5 text-center text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400">
            Already have an account?{" "}
            <Link
              href="/login"
              className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
            >
              Sign in
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
}
