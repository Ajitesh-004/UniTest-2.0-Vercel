"use client";

import React, { Suspense, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import {
  BookOpen,
  BrainCircuit,
  HelpCircle,
  Lightbulb,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useWorkspace } from "@/components/providers/WorkspaceProvider";
import { Button, Card, MasteryBadge, Skeleton } from "@/components/ui/Primitives";
import type { TutorChatMessage, TutorRequest } from "@/lib/schemas";
import { readTutorStream } from "@/lib/tutor-stream";
import { cn, createId } from "@/lib/utils";

const MarkdownRenderer = dynamic(
  () =>
    import("@/components/tutor/MarkdownRenderer").then(
      (mod) => mod.MarkdownRenderer
    ),
  { ssr: false, loading: () => <Skeleton className="h-16 w-full" /> }
);

const INTENT_MODES: {
  id: TutorRequest["intent"];
  label: string;
  desc: string;
}[] = [
  {
    id: "explain",
    label: "Step-by-Step Explanation",
    desc: "Complete explanation with examples, equations & code",
  },
  {
    id: "hint",
    label: "Socratic Hint",
    desc: "Guide my thinking without revealing the final answer",
  },
  {
    id: "mistake_review",
    label: "Review My Mistake",
    desc: "Explain why an answer was wrong and how to fix it",
  },
  {
    id: "analogy",
    label: "Real-World Analogy",
    desc: "Connect abstract concepts to everyday intuition",
  },
  {
    id: "revision",
    label: "Revision Sheet",
    desc: "Key takeaways, formulas & self-check practice",
  },
];

const DEFAULT_SUGGESTIONS = [
  "Give me a Socratic hint on my weakest concept without revealing the answer.",
  "Explain my most recent assessment mistake step by step with an example.",
  "Create a focused revision summary and 2 practice questions for my topics.",
];

function TutorViewContent() {
  const searchParams = useSearchParams();
  const {
    results,
    masteryProfile,
    studentAssessments,
    tutorHistory,
    saveTutorMessages,
  } = useWorkspace();

  const [intent, setIntent] = useState<TutorRequest["intent"]>("explain");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<TutorChatMessage[]>([]);
  const [streamingContent, setStreamingContent] = useState<string>("");
  const [suggestions, setSuggestions] = useState<string[]>(DEFAULT_SUGGESTIONS);
  const [loading, setLoading] = useState(false);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hydratedHistoryRef = useRef(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const activeRequestRef = useRef<AbortController | null>(null);

  useEffect(() => () => activeRequestRef.current?.abort(), []);

  useEffect(() => {
    if (!hydratedHistoryRef.current && tutorHistory.length > 0) {
      hydratedHistoryRef.current = true;
      setMessages(tutorHistory);
    }
  }, [tutorHistory]);

  useEffect(() => {
    const conceptParam = searchParams.get("concept");
    if (conceptParam) {
      setIntent("mistake_review");
      setInput(
        `Help me understand "${conceptParam}" step by step and clarify any mistakes from my assessment.`
      );
    }
  }, [searchParams]);

  // Smooth auto-scroll on new messages and live streaming deltas
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, streamingContent, loading]);

  const latestResult = results[0];
  const latestAssessment = studentAssessments[0];
  const hasStudyMaterial = Boolean(
    latestAssessment?.materialSummary || latestAssessment?.sourceTextExcerpt
  );

  const sendPrompt = async (messageText: string, isRetry = false) => {
    const trimmed = messageText.trim();
    if (!trimmed || activeRequestRef.current) return;

    setError(null);
    setLastFailedPrompt(null);

    const baseMessages = isRetry ? messages : [
      ...messages,
      {
        id: createId("msg"),
        role: "user" as const,
        content: trimmed,
        createdAt: new Date().toISOString(),
      },
    ];

    if (!isRetry) {
      setMessages(baseMessages);
      setInput("");
    }

    setLoading(true);
    setStreamingContent("");

    const recentMistakes = latestResult
      ? latestResult.evaluations
          .filter((e) => e.correctness !== "correct")
          .slice(0, 4)
          .map((e) => {
            const q = latestResult.unlockedQuestions.find(
              (item) => item.id === e.questionId
            );
            return {
              questionText: q?.questionText ?? e.relevantConcept,
              studentAnswer: e.studentResponse || "(Unanswered)",
              correctAnswer: q?.expectedAnswer ?? q?.correctAnswer ?? "",
              concept: e.relevantConcept,
            };
          })
      : [];

    const payload: TutorRequest = {
      message: trimmed,
      intent,
      history: baseMessages.slice(0, -1).slice(-12),
      context: {
        subject:
          latestResult?.subject ??
          latestAssessment?.subject ??
          masteryProfile[0]?.subject,
        academicLevel:
          latestResult?.academicLevel ??
          latestAssessment?.academicLevel ??
          "Undergraduate",
        materialSummary: latestAssessment?.materialSummary,
        sourceTextExcerpt: latestAssessment?.sourceTextExcerpt,
        weakConcepts: masteryProfile
          .filter((m) => m.status === "critical" || m.status === "developing")
          .map((m) => m.concept),
        misconceptions: masteryProfile.flatMap((m) => m.misconceptions),
        recentMistakes,
        masterySummary: masteryProfile.slice(0, 12).map((m) => ({
          concept: m.concept,
          score: m.masteryScore,
          status: m.status,
        })),
      },
    };

    const request = new AbortController();
    activeRequestRef.current = request;
    let hasVisibleReply = false;
    try {
      const res = await fetch("/api/tutor/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: request.signal,
      });

      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error || "Tutor failed to respond.");
      }

      const reply = await readTutorStream(res.body, (text) => {
        hasVisibleReply ||= Boolean(text.trim());
        setStreamingContent(text);
      }, request.signal);
      request.signal.throwIfAborted();

      const assistantMsg: TutorChatMessage = {
        id: createId("msg"),
        role: "assistant",
        content: reply.content,
        groundingType: reply.groundingType ?? (hasStudyMaterial ? "hybrid" : "general_knowledge"),
        createdAt: new Date().toISOString(),
      };

      const updatedConversation = [...baseMessages, assistantMsg];
      setMessages(updatedConversation);
      saveTutorMessages(updatedConversation);
      setStreamingContent("");

      if (reply.suggestedFollowUps.length > 0) {
        setSuggestions(reply.suggestedFollowUps);
      }
    } catch (err) {
      if (request.signal.aborted) return;
      if (!hasVisibleReply) setLastFailedPrompt(trimmed);
      setError(
        err instanceof Error
          ? err.message
          : "Unable to complete the tutor response."
      );
    } finally {
      if (activeRequestRef.current === request) {
        activeRequestRef.current = null;
        if (!request.signal.aborted) setLoading(false);
      }
    }
  };

  return (
    <AppShell
      title="AI Learning Tutor"
      subtitle="Context-aware step-by-step explanations, Socratic hints, code examples, and math derivations"
      actions={
        messages.length > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              activeRequestRef.current?.abort();
              activeRequestRef.current = null;
              setStreamingContent("");
              setLoading(false);
              setError(null);
              setLastFailedPrompt(null);
              setMessages([]);
              saveTutorMessages([]);
              setSuggestions(DEFAULT_SUGGESTIONS);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear Chat</span>
          </Button>
        ) : undefined
      }
    >
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Main Tutor Conversation Pane */}
        <div className="flex min-w-0 flex-col lg:col-span-8">
          <Card className="flex min-w-0 flex-col justify-between p-4 sm:p-5 lg:min-h-[600px]">
            {/* Pedagogical Mode Bar */}
            <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Tutoring Mode
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {INTENT_MODES.find((m) => m.id === intent)?.desc}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {INTENT_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setIntent(m.id)}
                    title={m.desc}
                    className={cn(
                      "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                      intent === m.id
                        ? "border-indigo-600 bg-indigo-600 text-white"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
                    )}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Messages Stream */}
            <div
              ref={scrollContainerRef}
              className="my-4 max-h-[min(50dvh,460px)] min-w-0 flex-1 space-y-4 overflow-y-auto pr-1 lg:max-h-[460px]"
            >
              {messages.length === 0 && !loading ? (
                <div className="flex h-full flex-col items-center justify-center py-14 text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 dark:text-indigo-400">
                    <BrainCircuit className="h-6 w-6" />
                  </div>
                  <h2 className="mt-3 text-base font-semibold text-slate-900 dark:text-white">
                    Ask About Any Concept, Formula, Code Problem, or Assessment Mistake
                  </h2>
                  <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    Choose <strong>Socratic Hint</strong> for guided clues without
                    spoilers, or <strong>Step-by-Step Explanation</strong> for complete
                    worked examples with equations and code.
                  </p>
                </div>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={cn(
                      "rounded-xl p-4",
                      msg.role === "user"
                        ? "ml-8 bg-indigo-600 text-sm leading-relaxed text-white"
                        : "mr-3 border border-slate-200 bg-slate-50/90 dark:border-slate-800 dark:bg-slate-900/90"
                    )}
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={cn(
                          "text-[11px] font-semibold",
                          msg.role === "user"
                            ? "text-indigo-100"
                            : "text-indigo-600 dark:text-indigo-400"
                        )}
                      >
                        {msg.role === "user" ? "You" : "UniTest Learning Tutor"}
                      </span>

                      {msg.role === "assistant" && msg.groundingType && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
                          <BookOpen className="h-3 w-3 text-teal-500" />
                          <span>
                            {msg.groundingType === "material_grounded" ||
                            msg.groundingType === "hybrid"
                              ? "Grounded in Study Material & Academic Context"
                              : "General Academic Knowledge"}
                          </span>
                        </span>
                      )}
                    </div>

                    {msg.role === "user" ? (
                      <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                    ) : (
                      <MarkdownRenderer content={msg.content} />
                    )}
                  </div>
                ))
              )}

              {/* Live Streaming Assistant Bubble */}
              {(loading || streamingContent) && (
                <div className="mr-3 rounded-xl border border-indigo-200/80 bg-slate-50/90 p-4 dark:border-indigo-900/60 dark:bg-slate-900/90">
                  <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                    {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>
                      {!loading ? "Incomplete reply" : streamingContent
                        ? "Writing explanation..."
                        : "Thinking & adapting to your learning profile..."}
                    </span>
                  </div>
                  {streamingContent ? (
                    <MarkdownRenderer content={streamingContent} />
                  ) : (
                    <div className="space-y-2">
                      <Skeleton className="h-4 w-3/4" />
                      <Skeleton className="h-4 w-1/2" />
                    </div>
                  )}
                </div>
              )}

              {/* Error + One-Click Retry */}
              {error && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200">
                  <span>{error}</span>
                  {lastFailedPrompt && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => sendPrompt(lastFailedPrompt, true)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Retry</span>
                    </Button>
                  )}
                </div>
              )}
            </div>

            {/* Suggested Follow-Ups & Composer */}
            <div className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-800">
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((sug, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => sendPrompt(sug)}
                    disabled={loading}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[11px] text-slate-700 transition-colors hover:border-indigo-400 hover:text-indigo-700 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-indigo-500"
                  >
                    <Lightbulb className="h-3 w-3 shrink-0 text-teal-500" />
                    <span className="min-w-0 text-left sm:max-w-[320px] sm:truncate">{sug}</span>
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendPrompt(input);
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask a question, paste code or an equation, or request a Socratic hint..."
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                <Button
                  type="submit"
                  variant="primary"
                  disabled={loading || !input.trim()}
                >
                  <Send className="h-4 w-4" />
                  <span>Send</span>
                </Button>
              </form>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Gemini processes your messages and relevant learning context. Leave out personal, confidential, or sensitive information.
              </p>
            </div>
          </Card>
        </div>

        {/* Right Context Panel: Active Assessment & Mastery Context */}
        <div className="min-w-0 space-y-4 lg:col-span-4">
          <Card className="p-5">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-teal-600 dark:text-teal-400">
              <Sparkles className="h-4 w-4" />
              <span>Personalized Learning Context</span>
            </div>

            {masteryProfile.length === 0 ? (
              <p className="mt-3 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                You can ask about any topic right away. Once you complete an assessment,
                the tutor automatically adapts explanations to your topic scores and
                recent mistakes.
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Explanations automatically adapt to your topic mastery:
                </p>
                {masteryProfile.slice(0, 6).map((m) => (
                  <div
                    key={m.concept}
                    className="flex items-center justify-between rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs dark:border-slate-800"
                  >
                    <span className="truncate pr-2 font-medium">{m.concept}</span>
                    <MasteryBadge status={m.status} score={m.masteryScore} />
                  </div>
                ))}
              </div>
            )}
          </Card>

          {latestResult && latestResult.misconceptionsSummary.length > 0 && (
            <Card className="p-5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                <HelpCircle className="h-4 w-4" />
                <span>Recent Misconceptions to Clear</span>
              </div>
              <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {latestResult.misconceptionsSummary.slice(0, 4).map((mc, i) => (
                  <li key={i}>• {mc}</li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </AppShell>
  );
}

export default function TutorPage() {
  return (
    <Suspense
      fallback={
        <AppShell title="AI Learning Tutor">
          <Skeleton className="h-96 w-full" />
        </AppShell>
      }
    >
      <TutorViewContent />
    </Suspense>
  );
}
