import { ApiError, Type } from "@google/genai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { GEMINI_CONFIG } from "@/config";
import { generateStructuredWithRetry } from "@/lib/gemini/client";
import { evaluateSubmissionAndPlanAdaptiveLoop } from "@/lib/gemini/evaluator-and-planner";
import { streamContextualTutorReply, type GeminiStreamChunk } from "@/lib/gemini/tutor";
import type { Assessment } from "@/lib/schemas";

const { generateContent, generateContentStream } = vi.hoisted(() => ({
  generateContent: vi.fn(),
  generateContentStream: vi.fn(),
}));

vi.mock("@google/genai", async (importOriginal) => ({
  ...await importOriginal<typeof import("@google/genai")>(),
  GoogleGenAI: class {
    models = { generateContent, generateContentStream };
  },
}));

const payload = {
  operation: "test.structured",
  systemInstruction: "Test instruction",
  parts: [{ inlineData: { mimeType: "application/pdf", data: "dGVzdA==" } }],
  responseSchema: { type: Type.OBJECT, properties: { answer: { type: Type.STRING } } },
  zodSchema: z.object({ answer: z.string() }),
};
const primary = "test-primary";
const reasoning = "test-reasoning";
const fallback = "test-fallback";
const laterFallback = "test-last-fallback";
const valid = { text: '{"answer":"valid"}' };
const request = { message: "Explain Raft", intent: "explain" as const, history: [] };

function providerError(status: number, body: Record<string, unknown> = {}) {
  return new ApiError({
    status,
    message: JSON.stringify({ error: { code: status, ...body } }),
  });
}

const modelMissing = () => providerError(404, {
  status: "NOT_FOUND",
  message: "models/gemini-3.5-flash-lite is not found for this API version.",
});

const quotaError = (quotaId: string, quotaDimensions: Record<string, string>) =>
  providerError(429, {
    status: "RESOURCE_EXHAUSTED",
    details: [{
      "@type": "type.googleapis.com/google.rpc.QuotaFailure",
      violations: [{ quotaId, quotaDimensions, quotaValue: "0" }],
    }],
  });

function cancelOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

async function* chunks(...values: GeminiStreamChunk[]) {
  for (const value of values) yield value;
}

async function readEvents(stream: ReadableStream<Uint8Array>) {
  const text = await new Response(stream).text();
  return text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
}

beforeEach(() => {
  vi.stubEnv("GEMINI_API_KEY", "offline-test-key");
  vi.stubEnv("GEMINI_MODEL_PRIMARY", primary);
  vi.stubEnv("GEMINI_MODEL_REASONING", reasoning);
  vi.stubEnv("GEMINI_MODEL_FALLBACK", `models/${primary},${fallback},${fallback},${laterFallback},${reasoning}`);
  generateContent.mockReset();
  generateContentStream.mockReset();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(Math, "random").mockReturnValue(0.5);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("structured Gemini reliability", () => {
  it("uses the configured primary and preserves PDF input and structured output", async () => {
    generateContent.mockResolvedValueOnce(valid);
    await expect(generateStructuredWithRetry(payload)).resolves.toEqual({
      modelUsed: primary, data: { answer: "valid" },
    });
    expect(generateContent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      model: primary,
      contents: [{ role: "user", parts: payload.parts }],
      config: expect.objectContaining({
        abortSignal: expect.any(AbortSignal),
        responseMimeType: "application/json",
        responseSchema: payload.responseSchema,
      }),
    }));
  });

  it("starts with reasoning when requested and follows unique fallback order", async () => {
    generateContent.mockRejectedValueOnce(modelMissing())
      .mockRejectedValueOnce(providerError(400, {
        status: "INVALID_ARGUMENT", message: "This model does not support PDF input. PDF is not supported by this model.",
      }))
      .mockResolvedValueOnce(valid);
    vi.stubEnv("GEMINI_MODEL_FALLBACK", `${reasoning},${fallback},models/${fallback},${laterFallback}`);
    await expect(generateStructuredWithRetry({ ...payload, tier: "reasoning" }))
      .resolves.toMatchObject({ modelUsed: laterFallback });
    expect(generateContent.mock.calls.map(([args]) => args.model)).toEqual([reasoning, fallback, laterFallback]);
    for (const [args] of generateContent.mock.calls) {
      expect(args.contents[0].parts).toEqual(payload.parts);
      expect(args.config.responseSchema).toEqual(payload.responseSchema);
    }
  });

  it("skips model-specific zero quota and access denial immediately", async () => {
    generateContent.mockRejectedValueOnce(quotaError("GenerateRequestsPerDayPerProjectPerModel", { model: primary }))
      .mockRejectedValueOnce(providerError(403, {
        status: "PERMISSION_DENIED",
        details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "MODEL_ACCESS_DENIED" }],
      }))
      .mockResolvedValueOnce(valid);
    await expect(generateStructuredWithRetry(payload)).resolves.toMatchObject({ modelUsed: laterFallback });
    expect(generateContent.mock.calls.map(([args]) => args.model)).toEqual([primary, fallback, laterFallback]);
  });

  it("waits for the provider's retry delay on a temporary 429", async () => {
    vi.useFakeTimers();
    generateContent.mockRejectedValueOnce(providerError(429, {
      status: "RESOURCE_EXHAUSTED",
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "2.5s" }],
    })).mockResolvedValueOnce(valid);
    const result = generateStructuredWithRetry(payload);
    await vi.advanceTimersByTimeAsync(2_499);
    expect(generateContent).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toMatchObject({ modelUsed: primary });
    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it("stops without cycling when the provider asks for a long rate-limit delay", async () => {
    generateContent.mockRejectedValueOnce(providerError(429, {
      details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "60s" }],
    }));
    await expect(generateStructuredWithRetry(payload)).rejects.toMatchObject({ statusCode: 429 });
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it("bounds retries to two per model and six total, leaving an attempt for each candidate", async () => {
    vi.useFakeTimers();
    generateContent.mockRejectedValue(providerError(503, { status: "UNAVAILABLE" }));
    const result = expect(generateStructuredWithRetry(payload)).rejects.toMatchObject({ statusCode: 503 });
    await vi.runAllTimersAsync();
    await result;
    expect(generateContent.mock.calls.map(([args]) => args.model)).toEqual([
      primary, primary, fallback, fallback, laterFallback, reasoning,
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [providerError(400, { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }] }), 503],
    [providerError(403, { status: "PERMISSION_DENIED", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "BILLING_DISABLED" }] }), 503],
    [quotaError("GenerateRequestsPerDayPerProject", { location: "global" }), 429],
    [providerError(429, { details: [{
      "@type": "type.googleapis.com/google.rpc.ErrorInfo",
      reason: "QUOTA_EXCEEDED",
      metadata: { quota_limit: "GenerateRequestsPerDayPerProject", consumer: "projects/test" },
    }] }), 429],
    [providerError(400, { status: "INVALID_ARGUMENT", message: "Request payload is too large." }), 502],
  ])("stops on a request-wide failure (%#)", async (error, statusCode) => {
    generateContent.mockRejectedValueOnce(error);
    await expect(generateStructuredWithRetry(payload)).rejects.toMatchObject({ statusCode });
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it("aborts timed-out transport attempts before starting another and enforces the overall deadline", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    generateContent.mockImplementation(({ config }) => {
      expect(signals.at(-1)?.aborted ?? true).toBe(true);
      signals.push(config.abortSignal);
      return cancelOnAbort(config.abortSignal);
    });
    const result = expect(generateStructuredWithRetry(payload)).rejects.toMatchObject({ statusCode: 504 });
    await vi.advanceTimersByTimeAsync(GEMINI_CONFIG.retry.structuredAttemptTimeoutMs - 1);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(
      GEMINI_CONFIG.retry.structuredDeadlineMs - GEMINI_CONFIG.retry.structuredAttemptTimeoutMs
    );
    await result;
    expect(signals).toHaveLength(2);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("honors cancellation before a request and during backoff", async () => {
    vi.useFakeTimers();
    const cancelled = new AbortController();
    cancelled.abort("private cancellation reason");
    await expect(generateStructuredWithRetry({ ...payload, signal: cancelled.signal }))
      .rejects.toMatchObject({ statusCode: 499 });
    expect(generateContent).not.toHaveBeenCalled();

    const caller = new AbortController();
    generateContent.mockRejectedValueOnce(providerError(503));
    const result = expect(generateStructuredWithRetry({ ...payload, signal: caller.signal }))
      .rejects.toMatchObject({ statusCode: 499 });
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();
    await result;
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts an in-flight SDK request on caller cancellation without falling back", async () => {
    const caller = new AbortController();
    generateContent.mockImplementation(({ config }) => cancelOnAbort(config.abortSignal));
    const result = generateStructuredWithRetry({ ...payload, signal: caller.signal });
    caller.abort();
    await expect(result).rejects.toMatchObject({ statusCode: 499 });
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(generateContent.mock.calls[0]?.[0].config.abortSignal.aborted).toBe(true);
  });

  it("rejects invalid JSON and schema violations before accepting a valid fallback", async () => {
    vi.useFakeTimers();
    generateContent.mockResolvedValueOnce({ text: "{ invalid" })
      .mockResolvedValueOnce({ text: '{"answer":123}' })
      .mockResolvedValueOnce(valid);
    const result = generateStructuredWithRetry(payload);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toEqual({ modelUsed: fallback, data: { answer: "valid" } });
  });

  it("rejects parseable JSON if the provider reports an incomplete generation", async () => {
    vi.useFakeTimers();
    generateContent.mockResolvedValueOnce({ ...valid, candidates: [{ finishReason: "MAX_TOKENS" }] })
      .mockResolvedValueOnce({ text: '{"answer":"complete"}', candidates: [{ finishReason: "STOP" }] });
    const result = generateStructuredWithRetry(payload);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toEqual({ modelUsed: primary, data: { answer: "complete" } });
    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it("does not back off or try another model when less than ten seconds remain", async () => {
    vi.useFakeTimers();
    generateContent.mockImplementationOnce(() => new Promise((_, reject) => {
      setTimeout(() => reject(providerError(503, { status: "UNAVAILABLE" })), 2_000);
    }));
    const result = generateStructuredWithRetry({ ...payload, deadlineAt: Date.now() + 11_000 });
    const check = expect(result).rejects.toMatchObject({ statusCode: 503 });
    await vi.advanceTimersByTimeAsync(2_000);
    await check;
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns a controlled failure when all candidate models are unavailable", async () => {
    generateContent.mockRejectedValue(modelMissing());
    await expect(generateStructuredWithRetry(payload)).rejects.toMatchObject({
      statusCode: 503, message: expect.stringContaining("No configured AI model"),
    });
    expect(generateContent.mock.calls.map(([args]) => args.model)).toEqual([
      primary, fallback, laterFallback, reasoning,
    ]);
  });
});

describe("subjective grading integrity", () => {
  it("rejects a schema-valid grading response that omits an attempted answer", async () => {
    const assessment: Assessment = {
      id: "test-assessment",
      title: "Databases",
      subject: "Computer Science",
      academicLevel: "Undergraduate",
      mode: "student",
      lifecycleStatus: "in_progress",
      attemptNumber: 1,
      isPreview: false,
      sharedWithClassroom: false,
      createdAt: "2026-12-02T00:00:00.000Z",
      durationMinutes: 20,
      totalMarks: 1,
      materialSummary: "Transactions",
      extractedConcepts: [],
      questions: [{
        id: "q1",
        type: "short_answer",
        questionText: "Define atomicity.",
        options: [],
        correctAnswer: "",
        expectedAnswer: "A transaction succeeds or fails as a unit.",
        explanation: "Atomicity is all-or-nothing execution.",
        difficulty: "easy",
        bloomLevel: "remember",
        topic: "Databases",
        concept: "Transactions",
        maxMarks: 1,
        rubric: [],
        sourceReference: null,
        educatorApproved: false,
      }],
      targetConcepts: ["Transactions"],
      educatorApproved: false,
    };
    generateContent.mockResolvedValueOnce({ text: '{"evaluations":[]}' });
    await expect(evaluateSubmissionAndPlanAdaptiveLoop({
      assessment,
      answers: [{ questionId: "q1", responseText: "All or nothing." }],
      durationTakenSeconds: 30,
      existingMasteryProfile: [],
    })).rejects.toMatchObject({
      statusCode: 502, message: expect.stringContaining("retry grading"),
    });
    expect(generateContent).toHaveBeenCalledTimes(1);
  });
});

describe("Gemini tutor stream reliability", () => {
  it("falls back before a delta and keeps split follow-up markers out of deltas", async () => {
    generateContentStream.mockResolvedValueOnce((async function* () {
      yield { text: "  " };
      throw modelMissing();
    })()).mockResolvedValueOnce(chunks(
      { text: "Logical clock\n---FOLL" },
      { text: "OWUPS---\nWhat is a term?", candidates: [{ finishReason: "STOP" }] }
    ));
    const events = await readEvents(await streamContextualTutorReply(request));
    expect(events).toEqual([
      { type: "delta", content: "Logical clock\n" },
      { type: "done", content: "Logical clock", modelUsed: fallback, groundingType: "general_knowledge",
        suggestedFollowUps: ["What is a term?"] },
    ]);
    expect(generateContentStream.mock.calls.map(([args]) => args.model)).toEqual([primary, fallback]);
  });

  it.each(["truncated", "provider-error"])("ends a %s stream without success or a restart", async failure => {
    const privateText = "private provider error with student information";
    generateContentStream.mockResolvedValueOnce((async function* () {
      yield { text: "Partial reply" };
      if (failure === "provider-error") throw providerError(503, { message: privateText });
    })());
    const events = await readEvents(await streamContextualTutorReply(request));
    expect(events).toEqual([
      { type: "delta", content: "Partial reply" },
      { type: "error", error: expect.any(String) },
    ]);
    expect(JSON.stringify(events)).not.toContain(privateText);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(privateText);
    expect(generateContentStream).toHaveBeenCalledTimes(1);
  });

  it("cancels the SDK iterator when the reader cancels", async () => {
    let sdkSignal: AbortSignal | undefined;
    const cleaned = vi.fn();
    generateContentStream.mockImplementation(async ({ config }) => {
      const signal: AbortSignal = config.abortSignal;
      sdkSignal = signal;
      return (async function* () {
        try {
          yield { text: "Partial reply" };
          await cancelOnAbort(signal);
        } finally {
          cleaned();
        }
      })();
    });
    const reader = (await streamContextualTutorReply(request)).getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    expect(sdkSignal?.aborted).toBe(true);
    await vi.waitFor(() => expect(cleaned).toHaveBeenCalledTimes(1));
    expect(generateContentStream).toHaveBeenCalledTimes(1);
  });

  it("enforces the stream deadline after partial content without starting another model", async () => {
    vi.useFakeTimers();
    generateContentStream.mockImplementation(async ({ config }) => (async function* () {
      yield { text: "Partial reply" };
      await cancelOnAbort(config.abortSignal);
    })());
    const events = readEvents(await streamContextualTutorReply(request));
    await vi.advanceTimersByTimeAsync(GEMINI_CONFIG.retry.streamDeadlineMs);
    expect((await events).map(event => event.type)).toEqual(["delta", "error"]);
    expect(generateContentStream).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("honors an earlier route cutoff after a visible tutor delta", async () => {
    vi.useFakeTimers();
    const aborted = vi.fn();
    generateContentStream.mockImplementation(async ({ config }) => (async function* () {
      yield { text: "Partial reply" };
      try {
        await cancelOnAbort(config.abortSignal);
      } finally {
        aborted();
      }
    })());
    const stream = await streamContextualTutorReply(request, undefined, undefined, Date.now() + 12_000);
    const events = readEvents(stream);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(aborted).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await events).toEqual([
      { type: "delta", content: "Partial reply" },
      { type: "error", error: expect.stringContaining("timed out") },
    ]);
    expect(aborted).toHaveBeenCalledOnce();
    expect(generateContentStream).toHaveBeenCalledTimes(1);
  });

  it("expires stalls before the first visible delta and can use a fallback", async () => {
    vi.useFakeTimers();
    generateContentStream.mockImplementationOnce(({ config }) => cancelOnAbort(config.abortSignal))
      .mockImplementationOnce(({ config }) => cancelOnAbort(config.abortSignal))
      .mockResolvedValueOnce(chunks({ text: "Fallback reply", candidates: [{ finishReason: "STOP" }] }));
    const events = readEvents(await streamContextualTutorReply(request));
    await vi.advanceTimersByTimeAsync(GEMINI_CONFIG.retry.streamStartTimeoutMs - 1);
    expect(generateContentStream).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(await events).toContainEqual(expect.objectContaining({ type: "done", modelUsed: fallback }));
    expect(generateContentStream.mock.calls.map(([args]) => args.model)).toEqual([primary, primary, fallback]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
