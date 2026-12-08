import "server-only";
import sharp from "sharp";
import { validateExamImage } from "./exam-image";
import { EXAM_ATTACHMENT_BYTES, type ExamAttachmentInput } from "./recovery-contracts";
import { ExamStudentError } from "./student-store";

let processing = 0;
export async function prepareExamAttachment(input: ExamAttachmentInput): Promise<ExamAttachmentInput> {
  if (!input.file) return input;
  const bytes = validateExamImage(input.file);
  if (!bytes) throw new ExamStudentError("Choose a valid JPEG, PNG or WebP under 2 MiB.", 400, "EXAM_ATTACHMENT_INVALID");
  if (processing >= 2) throw new ExamStudentError("Image processing is busy. Try again shortly.", 503, "EXAM_ATTACHMENT_BUSY");
  processing++;
  try {
    const output = await sharp(bytes, { failOn: "warning", limitInputPixels: 12_000_000, sequentialRead: true })
      .rotate().resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 88, effort: 2 }).timeout({ seconds: 3 }).toBuffer();
    if (output.length > EXAM_ATTACHMENT_BYTES) throw new Error("Output exceeds the attachment limit");
    return { ...input, file: { mimeType: "image/webp", base64Data: output.toString("base64") } };
  } catch {
    throw new ExamStudentError("This image could not be decoded within the examination limits.", 400, "EXAM_ATTACHMENT_INVALID");
  } finally { processing--; }
}
