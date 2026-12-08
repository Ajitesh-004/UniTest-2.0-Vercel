import { describe, expect, it, vi } from "vitest";
import { ExamSaveQueue } from "@/lib/exams/autosave-queue";
import { validateExamImage } from "@/lib/exams/exam-image";
import { EXAM_ATTACHMENT_BYTES, EXAM_CONTACT_MS, EXAM_INTERRUPTED_MS, EXAM_RECOVERY_MS } from "@/lib/exams/recovery-contracts";
import { contactState } from "@/lib/exams/recovery-store";
import { SYNTHETIC_PNG } from "./upload-fixtures";

describe("exam recovery policies", () => {
  it("uses the approved idle, interruption and recovery windows and clips recovery to the deadline", () => {
    const start = new Date(1_000_000);
    const row = { id: "fixture", lease_epoch: 1, last_seen_at: start, deadline_at: new Date(+start + 100_000), state: "in_progress" };
    expect(EXAM_CONTACT_MS).toBe(15_000);
    expect(EXAM_RECOVERY_MS).toBe(120_000);
    expect(contactState(row, new Date(+start + EXAM_INTERRUPTED_MS - 1)).state).toBe("in_progress");
    expect(contactState(row, new Date(+start + EXAM_INTERRUPTED_MS))).toMatchObject({
      state: "interrupted", recoverAt: new Date(+start + 45_000).toISOString(), recoveryUntil: row.deadline_at.toISOString(),
    });
  });

  it("coalesces rapid changes, submits serialized revisions, and skips unchanged answer writes", async () => {
    const queue = new ExamSaveQueue(0, []);
    const write = vi.fn(async (_id, _answer, revision: number) => revision + 1);
    queue.edit("a", { kind: "text", text: "a" });
    queue.edit("a", { kind: "text", text: "latest" });
    queue.edit("b", { kind: "option", optionId: "option-1" });
    await Promise.all([queue.flush(write), queue.flush(write)]);
    expect(write.mock.calls).toEqual([
      ["a", { kind: "text", text: "latest" }, 0], ["b", { kind: "option", optionId: "option-1" }, 1],
    ]);
    queue.edit("a", { kind: "text", text: "latest" });
    await queue.flush(write);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("keeps unacknowledged edits after a failed write and preserves newer edits during an in-flight save", async () => {
    const queue = new ExamSaveQueue(1, [{ questionId: "a", answer: { kind: "text", text: "original" } }]);
    queue.edit("a", { kind: "text", text: "changed" });
    await expect(queue.flush(async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(queue.revision).toBe(1);
    await queue.flush(async (_id, answer) => {
      expect(answer).toEqual({ kind: "text", text: "changed" });
      return 2;
    });
    queue.edit("a", { kind: "text", text: "during save" });
    const write = vi.fn(async (_id: string, _answer: unknown, revision: number) => {
      if (revision === 2) {
        queue.edit("a", { kind: "text", text: "original" });
        queue.edit("b", { kind: "option", optionId: "option-1" });
      }
      return revision + 1;
    });
    await queue.flush(write);
    expect(write.mock.calls).toEqual([
      ["a", { kind: "text", text: "during save" }, 2],
      ["a", { kind: "text", text: "original" }, 3],
      ["b", { kind: "option", optionId: "option-1" }, 4],
    ]);
    expect(queue.revision).toBe(5);
    expect(queue.dirty.size).toBe(0);
  });

  it("rebases a stale revision without discarding another question's pending edit", async () => {
    const queue = new ExamSaveQueue(0, [{ questionId: "c", answer: { kind: "text", text: "already saved" } }]);
    queue.edit("a", { kind: "text", text: "first draft" });
    queue.edit("b", { kind: "text", text: "second draft" });
    const write = vi.fn(async (question: string, _answer: unknown, revision: number) => {
      if (question === "a") {
        queue.revision = 4;
        return 5;
      }
      return revision + 1;
    });
    await queue.flush(write);
    expect(write.mock.calls.map(([question, , revision]) => [question, revision])).toEqual([["a", 0], ["b", 5]]);
    expect(queue.revision).toBe(6);
    expect(queue.saved.size).toBe(3);
    expect(queue.dirty.size).toBe(0);
  });

  it("checks attachment MIME, signatures, encoded size and pixel dimensions", () => {
    const png = { mimeType: "image/png", base64Data: SYNTHETIC_PNG };
    expect(validateExamImage(png)?.length).toBeGreaterThan(0);
    expect(validateExamImage({ ...png, mimeType: "image/jpeg" })).toBeNull();
    expect(validateExamImage({ ...png, base64Data: "AAAAAAAAAAAA" })).toBeNull();
    expect(validateExamImage({ ...png, base64Data: Buffer.alloc(EXAM_ATTACHMENT_BYTES + 1).toString("base64") })).toBeNull();
    const oversized = Buffer.from(png.base64Data, "base64");
    oversized.writeUInt32BE(8192, 16);
    expect(validateExamImage({ ...png, base64Data: oversized.toString("base64") })).toBeNull();
  });
});
