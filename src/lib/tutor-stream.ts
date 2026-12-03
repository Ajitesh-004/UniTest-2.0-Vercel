import type { TutorChatMessage } from "@/lib/schemas";

type Grounding = NonNullable<TutorChatMessage["groundingType"]>;

interface CompletedTutorReply {
  content: string;
  groundingType?: Grounding;
  suggestedFollowUps: string[];
}

export async function readTutorStream(
  body: ReadableStream<Uint8Array>,
  onText: (text: string) => void,
  signal: AbortSignal
): Promise<CompletedTutorReply> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let buffer = "";

  try {
    signal.throwIfAborted();
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = done ? "" : lines.pop() ?? "";

      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event?.type === "delta" && typeof event.content === "string") {
          onText(event.content);
        } else if (event?.type === "error") {
          throw new Error(typeof event.error === "string" ? event.error : "Streaming interrupted.");
        } else if (event?.type === "done") {
          if (typeof event.content !== "string" || !event.content.trim()) {
            throw new Error("The tutor returned an empty reply.");
          }
          const grounding = event.groundingType;
          return {
            content: event.content,
            groundingType: grounding === "hybrid" || grounding === "general_knowledge" ||
              grounding === "material_grounded" ? grounding : undefined,
            suggestedFollowUps: Array.isArray(event.suggestedFollowUps)
              ? event.suggestedFollowUps.filter((text: unknown): text is string => typeof text === "string")
              : [],
          };
        } else {
          throw new Error("The tutor returned an invalid response.");
        }
      }
      if (done) throw new Error("The tutor response was interrupted.");
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}
