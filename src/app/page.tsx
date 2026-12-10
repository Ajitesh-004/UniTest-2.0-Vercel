"use client";

import React, { useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Compass,
  FileCheck2,
  FileText,
  GraduationCap,
  Layers,
  Lightbulb,
  Menu,
  MessageSquareText,
  Moon,
  School,
  ShieldCheck,
  Sparkles,
  Sun,
  TrendingUp,
  Upload,
  Users,
  X,
} from "lucide-react";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { useAuth } from "@/components/providers/AuthProvider";
import { useTheme } from "@/components/providers/ThemeProvider";
import { PwaInstallAction } from "@/components/pwa/PwaProvider";
import { Button, Card } from "@/components/ui/Primitives";

const HOW_IT_WORKS_STEPS = [
  {
    step: "01",
    title: "Choose a topic or upload study material",
    description:
      "Enter any subject topic, paste your class notes, or upload a textbook PDF or diagram image to set up your study session.",
    icon: Upload,
  },
  {
    step: "02",
    title: "Take a personalized practice test",
    description:
      "Work through multiple-choice, true/false, and written questions matched to your academic level and study goals.",
    icon: ClipboardCheck,
  },
  {
    step: "03",
    title: "Receive detailed feedback and identify areas for improvement",
    description:
      "Review clear explanations, earn partial credit for valid steps on written answers, and see exactly which concepts need attention.",
    icon: Lightbulb,
  },
  {
    step: "04",
    title: "Practice again and track your progress",
    description:
      "Follow a personalized study plan, ask the AI tutor for guided hints, and take focused follow-up practice tests as you improve.",
    icon: TrendingUp,
  },
] as const;

const KEY_FEATURES = [
  {
    title: "Learn from Your Own Material",
    description:
      "Turn syllabus topics, lecture notes, textbook PDFs, or diagram images into structured practice tests and study guides in seconds.",
    icon: BookOpen,
  },
  {
    title: "Smart Grading & Feedback",
    description:
      "Get instant scoring on objective questions plus thoughtful, step-by-step feedback and partial credit on written and handwritten answers.",
    icon: FileCheck2,
  },
  {
    title: "Understand Your Learning Gaps",
    description:
      "Spot the difference between concepts you have mastered, areas needing quick review, and topics you have not practiced yet.",
    icon: BarChart3,
  },
  {
    title: "Guided AI Learning Tutor",
    description:
      "Ask questions anytime to get step-by-step hints, clear examples, and math or code explanations without spoiling the answer upfront.",
    icon: MessageSquareText,
  },
  {
    title: "Question Paper & PDF Studio",
    description:
      "Design structured exams with custom marks, durations, and Bloom's Taxonomy levels, check question clarity, and export clean PDFs.",
    icon: FileText,
  },
  {
    title: "Classrooms with Privacy Controls",
    description:
      "Teachers share a simple join code to follow class progress while students stay in control of what they share.",
    icon: Users,
  },
] as const;

const WHY_UNITEST_POINTS = [
  {
    traditional: "Static worksheets give every student the exact same questions.",
    unitest: "Practice adapts to focus on the specific concepts you need to strengthen.",
    title: "Tailored to Every Learner",
  },
  {
    traditional: "Most online quizzes stop at a percentage score with little explanation.",
    unitest:
      "Clear feedback explains why an answer missed the mark and guides your next study step.",
    title: "Feedback That Actually Teaches",
  },
  {
    traditional: "Formatting question papers and separate answer keys takes hours.",
    unitest:
      "Teachers draft, review, edit, and export polished papers and marking keys in minutes.",
    title: "Saves Hours for Educators",
  },
] as const;

export default function LandingPage() {
  const { theme, toggleTheme } = useTheme();
  const { user, authLoading } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuButton = useRef<HTMLButtonElement>(null);

  const isTeacher = user?.role === "teacher";
  const isStudent = user?.role === "student";
  const dashboardHref = isTeacher ? "/educator" : "/dashboard";
  const dashboardLabel = isTeacher ? "Teacher Dashboard" : "Student Dashboard";

  // Auth- & role-aware target routes that strictly respect RBAC
  const startPracticeHref = isStudent
    ? "/create"
    : "/login?next=%2Fcreate";
  const createPaperHref = isTeacher
    ? "/create?mode=educator"
    : "/login?next=%2Fcreate%3Fmode%3Deducator";

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-navy-950 dark:text-slate-100">
      {/* Top Navigation */}
      <header
        className="sticky top-[var(--safe-top)] z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur-md dark:border-slate-800/80 dark:bg-navy-950/95"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !mobileMenuOpen) return;
          setMobileMenuOpen(false);
          mobileMenuButton.current?.focus();
        }}
      >
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            aria-label="UniTest Home"
          >
            <UniTestLogo size="md" />
          </Link>

          <nav
            className="hidden items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300 xl:flex"
            aria-label="Homepage sections"
          >
            <a
              href="#how-it-works"
              className="transition-colors hover:text-indigo-600 dark:hover:text-indigo-400"
            >
              How It Works
            </a>
            <a
              href="#students-and-teachers"
              className="transition-colors hover:text-indigo-600 dark:hover:text-indigo-400"
            >
              For Students &amp; Teachers
            </a>
            <a
              href="#features"
              className="transition-colors hover:text-indigo-600 dark:hover:text-indigo-400"
            >
              Key Features
            </a>
            <a
              href="#why-unitest"
              className="transition-colors hover:text-indigo-600 dark:hover:text-indigo-400"
            >
              Personalized Learning
            </a>
            {!authLoading && user && (
              <Link
                href={dashboardHref}
                className="font-semibold text-indigo-600 transition-colors hover:text-indigo-500 dark:text-indigo-400"
              >
                Dashboard
              </Link>
            )}
          </nav>

          <div className="flex items-center gap-2">
            <PwaInstallAction variant="mobile-icon" className="sm:hidden" />

            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800 xl:size-[38px]"
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
              title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4 text-amber-400" />
              ) : (
                <Moon className="h-4 w-4 text-slate-700" />
              )}
            </button>

            <PwaInstallAction variant="navbar" className="hidden sm:inline-flex" />

            {!authLoading && user ? (
              <Link href={dashboardHref} className="hidden sm:inline-flex">
                <Button variant={isTeacher ? "teal" : "primary"} size="sm">
                  <span>{dashboardLabel}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </Link>
            ) : (
              <div className="hidden items-center gap-2 sm:flex">
                <Link href="/login">
                  <Button variant="outline" size="sm">
                    Sign In
                  </Button>
                </Link>
                <Link href="/signup">
                  <Button variant="primary" size="sm">
                    <span>Get Started</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                </Link>
              </div>
            )}

            <button
              type="button"
              ref={mobileMenuButton}
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800 xl:hidden"
              aria-expanded={mobileMenuOpen}
              aria-controls={mobileMenuOpen ? "homepage-menu" : undefined}
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
            >
              {mobileMenuOpen ? (
                <X className="h-4 w-4" />
              ) : (
                <Menu className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {/* Mobile & Tablet Navigation Drawer */}
        {mobileMenuOpen && (
          <div id="homepage-menu" className="max-h-[calc(var(--app-min-height)-4rem)] overflow-y-auto overscroll-contain border-t border-slate-200 bg-white px-4 py-4 dark:border-slate-800 dark:bg-navy-900 xl:hidden">
            <nav aria-label="Homepage sections" className="flex flex-col space-y-2.5 text-sm font-medium text-slate-700 [&>a]:flex [&>a]:min-h-11 [&>a]:items-center dark:text-slate-200">
              <a
                href="#how-it-works"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg px-2.5 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                How It Works
              </a>
              <a
                href="#students-and-teachers"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg px-2.5 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                For Students &amp; Teachers
              </a>
              <a
                href="#features"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg px-2.5 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Key Features
              </a>
              <a
                href="#why-unitest"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg px-2.5 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Personalized Learning
              </a>
              <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                <div className="flex flex-wrap gap-2">
                  {user ? (
                    <Link
                      href={dashboardHref}
                      onClick={() => setMobileMenuOpen(false)}
                      className="w-full"
                    >
                      <Button
                        variant={isTeacher ? "teal" : "primary"}
                        className="w-full"
                      >
                        <span>{dashboardLabel}</span>
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </Link>
                  ) : (
                    <>
                      <Link
                        href="/login"
                        onClick={() => setMobileMenuOpen(false)}
                        className="flex-1"
                      >
                        <Button variant="outline" className="w-full">
                          Sign In
                        </Button>
                      </Link>
                      <Link
                        href="/signup"
                        onClick={() => setMobileMenuOpen(false)}
                        className="flex-1"
                      >
                        <Button variant="primary" className="w-full">
                          Get Started
                        </Button>
                      </Link>
                    </>
                  )}
                </div>
                <PwaInstallAction
                  variant="mobile-menu"
                  onActionComplete={() => setMobileMenuOpen(false)}
                />
              </div>
            </nav>
          </div>
        )}
      </header>

      <main>
        {/* 1. Hero Section */}
        <section className="relative overflow-hidden border-b border-slate-200/80 bg-white py-14 dark:border-slate-800/80 dark:bg-navy-900 sm:py-22">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="grid items-center gap-12 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <div className="inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50/80 px-3.5 py-1 text-xs font-semibold text-indigo-700 dark:border-indigo-800/80 dark:bg-indigo-950/60 dark:text-indigo-300">
                  <Sparkles className="h-3.5 w-3.5 text-teal-500" />
                  <span>Personalized Learning &amp; Smart Assessments</span>
                </div>

                <h1 className="mt-5 text-3xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-5xl sm:leading-[1.12]">
                  Assess Smarter.{" "}
                  <span className="text-indigo-600 dark:text-indigo-400">
                    Learn Better.
                  </span>
                </h1>

                <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-600 dark:text-slate-300 sm:text-lg">
                  Create personalized practice tests, understand your strengths and
                  weaknesses, and improve with AI-powered feedback. UniTest helps
                  students learn at their own pace and teachers create better
                  assessments with ease.
                </p>

                {/* Auth- & Role-Aware Primary Call-to-Action Buttons */}
                <div className="mt-8 flex flex-wrap items-center gap-3">
                  {isStudent ? (
                    <>
                      <Link href="/create">
                        <Button variant="primary" size="lg">
                          <GraduationCap className="h-4 w-4" />
                          <span>Start a Practice Test</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </Link>
                      <Link href="/dashboard">
                        <Button variant="outline" size="lg">
                          Student Dashboard
                        </Button>
                      </Link>
                    </>
                  ) : isTeacher ? (
                    <>
                      <Link href="/create?mode=educator">
                        <Button variant="teal" size="lg">
                          <School className="h-4 w-4" />
                          <span>Create Question Paper</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </Link>
                      <Link href="/educator">
                        <Button variant="outline" size="lg">
                          Teacher Dashboard
                        </Button>
                      </Link>
                    </>
                  ) : (
                    <>
                      <Link href="/signup">
                        <Button variant="primary" size="lg">
                          <span>Get Started</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </Link>
                      <Link href={startPracticeHref}>
                        <Button variant="outline" size="lg">
                          <GraduationCap className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                          <span>Start a Practice Test</span>
                        </Button>
                      </Link>
                      <Link href={createPaperHref}>
                        <Button variant="teal" size="lg">
                          <School className="h-4 w-4" />
                          <span>Create Question Paper</span>
                        </Button>
                      </Link>
                    </>
                  )}
                </div>

                <PwaInstallAction variant="hero" className="mt-4" />

                <div className="mt-8 grid grid-cols-1 gap-3 border-t border-slate-200 pt-6 text-xs font-medium text-slate-600 dark:border-slate-800 dark:text-slate-400 sm:grid-cols-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-500" />
                    <span>Topics, notes, PDFs &amp; images</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-500" />
                    <span>Objective &amp; written answer feedback</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-500" />
                    <span>Designed for self-study &amp; classrooms</span>
                  </div>
                </div>
              </div>

              {/* Hero Right Visual — Learning Experience Preview */}
              <div className="lg:col-span-5">
                <Card className="border-slate-200/90 bg-slate-50/80 p-6 shadow-md dark:border-slate-800 dark:bg-navy-950/90">
                  <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                          Personalized Learning
                        </span>
                        <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                          Illustrative preview
                        </span>
                      </div>
                      <h2 className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                        Your Learning Journey
                      </h2>
                    </div>
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
                      <Compass className="h-5 w-5" />
                    </div>
                  </div>

                  {/* Interactive-look visual snapshot of the learner journey */}
                  <div className="mt-4 space-y-3">
                    <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        Smart Grading &amp; Feedback
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                        Clear step-by-step explanations highlight what you got right
                        and how to refine partial answers.
                      </p>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        Discover Your Strengths &amp; Weaknesses
                      </div>
                      <div className="mt-2.5 space-y-2">
                        <div>
                          <div className="flex justify-between text-[11px] text-slate-600 dark:text-slate-400">
                            <span>Core Principles &amp; Definitions</span>
                            <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                              Strong
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                            <div className="h-full w-[88%] rounded-full bg-emerald-500" />
                          </div>
                        </div>
                        <div>
                          <div className="flex justify-between text-[11px] text-slate-600 dark:text-slate-400">
                            <span>Problem-Solving Applications</span>
                            <span className="font-semibold text-amber-600 dark:text-amber-400">
                              Needs Practice
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                            <div className="h-full w-[54%] rounded-full bg-amber-500" />
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/60 p-3.5 dark:border-indigo-900/70 dark:bg-indigo-950/40">
                      <div className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                        Practice &amp; Improve
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                        Generates a focused revision plan and a custom follow-up
                        quiz on your weaker topics.
                      </p>
                    </div>
                  </div>
                </Card>
              </div>
            </div>
          </div>
        </section>

        {/* 2. How It Works */}
        <section id="how-it-works" className="scroll-mt-16 py-16 sm:py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-2xl text-center">
              <span className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                How It Works
              </span>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
                Four simple steps to confident learning
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400 sm:text-base">
                Start with any chapter or study handout and build real understanding
                one practice session at a time.
              </p>
            </div>

            <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              {HOW_IT_WORKS_STEPS.map((item) => {
                const Icon = item.icon;
                return (
                  <Card
                    key={item.step}
                    className="flex flex-col justify-between p-6 transition-shadow hover:shadow-md"
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
                          <Icon className="h-5 w-5" />
                        </div>
                        <span className="font-mono text-xs font-bold text-slate-400 dark:text-slate-500">
                          STEP {item.step}
                        </span>
                      </div>
                      <h3 className="mt-4 text-base font-bold text-slate-900 dark:text-white">
                        {item.title}
                      </h3>
                      <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400 sm:text-sm">
                        {item.description}
                      </p>
                    </div>
                  </Card>
                );
              })}
            </div>
          </div>
        </section>

        {/* 3 & 4. For Students & For Teachers */}
        <section
          id="students-and-teachers"
          className="scroll-mt-16 border-y border-slate-200/80 bg-white py-16 dark:border-slate-800/80 dark:bg-navy-900 sm:py-20"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-3xl text-center">
              <span className="text-xs font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                For Students &amp; Teachers
              </span>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
                Dedicated tools for self-paced study and classroom teaching
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400 sm:text-base">
                Whether you are preparing for an upcoming exam or creating one for
                your class, UniTest gives you a clean, focused workspace.
              </p>
            </div>

            <div className="mt-12 grid gap-8 lg:grid-cols-2">
              {/* For Students */}
              <Card className="flex flex-col justify-between p-6 sm:p-8">
                <div>
                  <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
                      <GraduationCap className="h-5 w-5" />
                    </div>
                    <div>
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                        For Students
                      </span>
                      <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                        Practice at your own pace and master tough topics
                      </h3>
                    </div>
                  </div>

                  <ul className="mt-6 space-y-3 text-sm text-slate-600 dark:text-slate-300">
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                      <span>
                        <strong>Personalized practice tests</strong> created from
                        your syllabus topics, class notes, or textbook PDFs.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                      <span>
                        <strong>Instant, constructive feedback</strong> on both
                        multiple-choice and written or diagram answers.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                      <span>
                        <strong>Clear progress tracking</strong> across every
                        subject and concept you practice over time.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                      <span>
                        <strong>AI Learning Tutor &amp; study plans</strong> that
                        guide you step by step whenever you get stuck.
                      </span>
                    </li>
                  </ul>
                </div>

                <div className="mt-8 border-t border-slate-200 pt-5 dark:border-slate-800">
                  {isStudent ? (
                    <div className="flex flex-wrap gap-3">
                      <Link href="/dashboard">
                        <Button variant="primary">
                          <span>Student Dashboard</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </Link>
                      <Link href="/create">
                        <Button variant="outline">Start a Practice Test</Button>
                      </Link>
                    </div>
                  ) : isTeacher ? (
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      You are signed in with a Teacher account. You can preview any
                      generated paper from a student&apos;s perspective inside your{" "}
                      <Link
                        href="/educator"
                        className="font-semibold text-teal-600 hover:underline dark:text-teal-400"
                      >
                        Teacher Dashboard
                      </Link>
                      .
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-3">
                      <Link href="/signup">
                        <Button variant="primary">
                          <span>Get Started as a Student</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </Link>
                      <Link href={startPracticeHref}>
                        <Button variant="outline">Start a Practice Test</Button>
                      </Link>
                    </div>
                  )}
                </div>
              </Card>

              {/* For Teachers */}
              <Card className="flex flex-col justify-between p-6 sm:p-8">
                <div>
                  <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-600/10 text-teal-600 dark:bg-teal-500/15 dark:text-teal-400">
                      <School className="h-5 w-5" />
                    </div>
                    <div>
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                        For Teachers
                      </span>
                      <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                        Create high-quality exams and follow class progress
                      </h3>
                    </div>
                  </div>

                  <ul className="mt-6 space-y-3 text-sm text-slate-600 dark:text-slate-300">
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-500" />
                      <span>
                        <strong>AI-assisted question paper generation</strong> from
                        curriculum topics, chapters, or uploaded reference PDFs.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-500" />
                      <span>
                        <strong>Customizable assessment patterns</strong> with
                        flexible question types, marks, difficulty, and Bloom&apos;s
                        Taxonomy balance.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-500" />
                      <span>
                        <strong>Question quality checking &amp; PDF exports</strong>{" "}
                        to review clarity, edit items, and print separate Question
                        Papers and Answer Keys.
                      </span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-500" />
                      <span>
                        <strong>Classroom management &amp; analytics</strong> to
                        spot class-wide weak topics and common mistakes early.
                      </span>
                    </li>
                  </ul>
                </div>

                <div className="mt-8 border-t border-slate-200 pt-5 dark:border-slate-800">
                  {isTeacher ? (
                    <div className="flex flex-wrap gap-3">
                      <Link href="/educator">
                        <Button variant="teal">
                          <span>Teacher Dashboard</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </Link>
                      <Link href="/create?mode=educator">
                        <Button variant="outline">Create Question Paper</Button>
                      </Link>
                    </div>
                  ) : isStudent ? (
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Teacher tools require a dedicated Teacher account. You can
                      join your instructor&apos;s classroom anytime from{" "}
                      <Link
                        href="/classrooms"
                        className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        My Classrooms
                      </Link>
                      .
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-3">
                      <Link href="/signup">
                        <Button variant="teal">
                          <span>Create Teacher Account</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
                      </Link>
                      <Link href={createPaperHref}>
                        <Button variant="outline">Create Question Paper</Button>
                      </Link>
                    </div>
                  )}
                </div>
              </Card>
            </div>
          </div>
        </section>

        {/* 5. Key Features */}
        <section id="features" className="scroll-mt-16 py-16 sm:py-20">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-2xl text-center">
              <span className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                Key Features
              </span>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
                Everything you need in one learning platform
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400 sm:text-base">
                Thoughtfully designed tools that keep study sessions productive and
                assessment preparation straightforward.
              </p>
            </div>

            <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {KEY_FEATURES.map((feat) => {
                const Icon = feat.icon;
                return (
                  <Card
                    key={feat.title}
                    className="p-6 transition-shadow hover:shadow-md"
                  >
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-indigo-600 dark:bg-slate-800 dark:text-indigo-400">
                      <Icon className="h-5 w-5" />
                    </div>
                    <h3 className="mt-4 text-base font-bold text-slate-900 dark:text-white">
                      {feat.title}
                    </h3>
                    <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400 sm:text-sm">
                      {feat.description}
                    </p>
                  </Card>
                );
              })}
            </div>
          </div>
        </section>

        {/* 6. Why UniTest? / Personalized Learning */}
        <section
          id="why-unitest"
          className="scroll-mt-16 border-t border-slate-200/80 bg-white py-16 dark:border-slate-800/80 dark:bg-navy-900 sm:py-20"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-3xl text-center">
              <span className="text-xs font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">
                Why UniTest?
              </span>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
                Assessments designed to help you improve, not just grade you
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400 sm:text-base">
                Most test tools end the moment you submit your answers. UniTest
                turns every quiz into a clear next step for students and teachers.
              </p>
            </div>

            <div className="mt-12 grid gap-6 md:grid-cols-3">
              {WHY_UNITEST_POINTS.map((point) => (
                <Card key={point.title} className="flex flex-col justify-between p-6">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-600 dark:text-teal-400">
                      <Layers className="h-4 w-4" />
                      <span>{point.title}</span>
                    </div>
                    <div className="mt-4 rounded-lg border border-slate-200/80 bg-slate-50 p-3 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        Traditional tests:
                      </span>{" "}
                      {point.traditional}
                    </div>
                    <p className="mt-3.5 text-sm font-medium leading-relaxed text-slate-900 dark:text-white">
                      {point.unitest}
                    </p>
                  </div>
                </Card>
              ))}
            </div>

            <div className="mt-8 flex items-center justify-center gap-2 text-center text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="h-4 w-4 shrink-0 text-teal-500" />
              <span>
                Educators stay in full control—review, edit, and approve every
                question paper and marking guide before sharing with students.
              </span>
            </div>
          </div>
        </section>

        {/* 7. Final Call to Action */}
        <section className="py-16 sm:py-20">
          <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
            <Card className="border-indigo-200/80 bg-white p-8 text-center shadow-md dark:border-indigo-900/60 dark:bg-navy-900 sm:p-12">
              <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
                Ready to assess smarter and learn better?
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-slate-600 dark:text-slate-300 sm:text-base">
                Join as a student to start personalized practice and track your
                progress, or sign up as a teacher to build better assessments for
                your classroom.
              </p>

              <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                {user ? (
                  <>
                    <Link href={dashboardHref}>
                      <Button
                        variant={isTeacher ? "teal" : "primary"}
                        size="lg"
                      >
                        <span>Open {dashboardLabel}</span>
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </Link>
                    <Link
                      href={isTeacher ? "/create?mode=educator" : "/create"}
                    >
                      <Button variant="outline" size="lg">
                        {isTeacher
                          ? "Create Question Paper"
                          : "Start a Practice Test"}
                      </Button>
                    </Link>
                  </>
                ) : (
                  <>
                    <Link href="/signup">
                      <Button variant="primary" size="lg">
                        <span>Create Free Account</span>
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                    </Link>
                    <Link href="/login">
                      <Button variant="outline" size="lg">
                        Sign In
                      </Button>
                    </Link>
                  </>
                )}
              </div>
            </Card>
          </div>
        </section>
      </main>

      {/* 8. Professional Footer */}
      <footer className="border-t border-slate-200 bg-white py-12 dark:border-slate-800 dark:bg-navy-900">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid gap-8 md:grid-cols-12">
            <div className="md:col-span-5">
              <UniTestLogo size="md" showTagline />
              <p className="mt-3 max-w-sm text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                Personalized practice tests, clear feedback, and streamlined
                question paper creation for students, teachers, schools, and
                colleges.
              </p>
              <PwaInstallAction variant="compact" className="mt-4" />
            </div>

            <div className="grid grid-cols-2 gap-8 sm:grid-cols-2 md:col-span-7 md:justify-items-end">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-900 dark:text-white">
                  Platform
                </h3>
                <ul className="mt-3 space-y-2 text-xs text-slate-600 dark:text-slate-400">
                  <li>
                    <a
                      href="#how-it-works"
                      className="hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      How It Works
                    </a>
                  </li>
                  <li>
                    <a
                      href="#students-and-teachers"
                      className="hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      For Students &amp; Teachers
                    </a>
                  </li>
                  <li>
                    <a
                      href="#features"
                      className="hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      Key Features
                    </a>
                  </li>
                  <li>
                    <a
                      href="#why-unitest"
                      className="hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      Personalized Learning
                    </a>
                  </li>
                </ul>
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-900 dark:text-white">
                  Account &amp; Access
                </h3>
                <ul className="mt-3 space-y-2 text-xs text-slate-600 dark:text-slate-400">
                  {user ? (
                    <>
                      <li>
                        <Link
                          href={dashboardHref}
                          className="hover:text-indigo-600 dark:hover:text-indigo-400"
                        >
                          {dashboardLabel}
                        </Link>
                      </li>
                      <li>
                        <Link
                          href="/profile"
                          className="hover:text-indigo-600 dark:hover:text-indigo-400"
                        >
                          Account Profile
                        </Link>
                      </li>
                      <li>
                        <Link
                          href="/settings"
                          className="hover:text-indigo-600 dark:hover:text-indigo-400"
                        >
                          Settings
                        </Link>
                      </li>
                    </>
                  ) : (
                    <>
                      <li>
                        <Link
                          href="/signup"
                          className="hover:text-indigo-600 dark:hover:text-indigo-400"
                        >
                          Create Account
                        </Link>
                      </li>
                      <li>
                        <Link
                          href="/login"
                          className="hover:text-indigo-600 dark:hover:text-indigo-400"
                        >
                          Sign In
                        </Link>
                      </li>
                      <li>
                        <Link
                          href="/forgot-password"
                          className="hover:text-indigo-600 dark:hover:text-indigo-400"
                        >
                          Reset Password
                        </Link>
                      </li>
                    </>
                  )}
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-10 flex flex-col items-center justify-between gap-3 border-t border-slate-200 pt-6 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400 sm:flex-row">
            <p>&copy; {new Date().getFullYear()} UniTest. All rights reserved.</p>
            <nav aria-label="Legal" className="flex flex-wrap justify-center gap-4">
              <Link href="/privacy" className="hover:underline">Privacy Policy</Link>
              <Link href="/terms" className="hover:underline">Terms of Use</Link>
            </nav>
          </div>
        </div>
      </footer>
    </div>
  );
}
