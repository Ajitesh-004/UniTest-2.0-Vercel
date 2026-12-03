import {
  decodedBase64Bytes,
  DOCUMENT_MIME_TYPES,
  fileLimit,
  fileLimitMessage,
  formatUploadBytes,
  HANDWRITTEN_MIME_TYPES,
  isPlainText,
  mediaSignature,
  NODE_UPLOAD_LIMITS,
  type UploadLimits,
  type UploadMode,
} from "./upload-policy";
import type { UploadedMedia } from "@/lib/schemas";

interface AttachmentCandidateInput {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

type ValidationResult = { valid: true; error?: never } | { valid: false; error: string };

function validateCandidate(
  input: AttachmentCandidateInput,
  mode: UploadMode,
  maxBytes: number
): ValidationResult {
  const allowed: readonly string[] = mode === "handwritten" ? HANDWRITTEN_MIME_TYPES : DOCUMENT_MIME_TYPES;
  if (!allowed.includes(input.mimeType)) {
    return {
      valid: false,
      error: mode === "handwritten"
        ? "Unsupported file type. Choose a PNG, JPEG, or WebP image."
        : "Unsupported file type. Choose a PDF, PNG, JPEG, WebP, or TXT file.",
    };
  }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    return { valid: false, error: "The selected file is empty. Choose a valid file." };
  }
  if (input.sizeBytes > maxBytes) {
    return { valid: false, error: fileLimitMessage(input.mimeType, maxBytes) };
  }
  return { valid: true };
}

export function validateAnswerAttachmentCandidate(input: AttachmentCandidateInput): ValidationResult {
  return validateCandidate(input, "handwritten", NODE_UPLOAD_LIMITS.handwrittenBytes);
}

export function validateTotalSubmissionPayloadBytes(
  serializedJson: string,
  maxBytes: number = NODE_UPLOAD_LIMITS.requestBytes
): ValidationResult {
  const byteLength = new Blob([serializedJson]).size;
  if (byteLength > maxBytes) {
    return {
      valid: false,
      error: `The combined request exceeds ${formatUploadBytes(maxBytes)}. Remove or replace an attachment with a smaller file. For PDFs, choose a smaller section.`,
    };
  }
  return { valid: true };
}

function readFileAsBase64(file: File): Promise<UploadedMedia> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      const base64Data = raw.slice(raw.indexOf(",") + 1);
      if (!base64Data) {
        reject(new Error("Could not read the selected file."));
        return;
      }
      resolve({ fileName: file.name, mimeType: file.type, base64Data });
    };
    reader.onerror = reader.onabort = () => reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(file);
  });
}

async function isOptimizableImage(file: File) {
  if (file.type === "image/jpeg") return true;
  if (file.type !== "image/png") return false;

  // Preserve animated PNG and WebP originals so canvas cannot drop their frames.
  // PNG animation control precedes image data. Skip optimization if the bounded
  // header read cannot establish that the PNG is static.
  const header = new DataView(await file.slice(0, 64 * 1024).arrayBuffer());
  for (let offset = 8; offset + 8 <= header.byteLength;) {
    const type = header.getUint32(offset + 4);
    if (type === 0x6163544c) return false; // acTL
    if (type === 0x49444154) return true; // IDAT
    offset += 12 + header.getUint32(offset);
  }
  return false;
}

async function optimizeImage(file: File): Promise<UploadedMedia | null> {
  if (file.size <= 850 * 1024 || typeof document === "undefined" || !await isOptimizableImage(file)) {
    return null;
  }

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();

    // The browser decodes the EXIF orientation before drawing to the canvas.
    const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    try {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      // Unsupported WebP encoders return PNG. Both formats preserve transparency.
      const encoded = canvas.toDataURL("image/webp", 0.9);
      const mimeType = encoded.startsWith("data:image/webp;base64,") ? "image/webp"
        : encoded.startsWith("data:image/png;base64,") ? "image/png" : null;
      if (!mimeType) return null;

      const base64Data = encoded.slice(encoded.indexOf(",") + 1);
      if (!base64Data || decodedBase64Bytes(base64Data) >= file.size) return null;

      const extension = mimeType === "image/webp" ? "webp" : "png";
      const fileName = `${file.name.replace(/\.[^.]+$/, "")}.${extension}`;
      return { fileName, mimeType, base64Data };
    } finally {
      canvas.width = canvas.height = 0;
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function prepareAttachment(file: File, mode: UploadMode, limits: UploadLimits): Promise<UploadedMedia> {
  const maxBytes = fileLimit(limits, mode);
  const image = file.type.startsWith("image/");
  const inputLimit = image ? Math.max(maxBytes, fileLimit(NODE_UPLOAD_LIMITS, mode)) : maxBytes;
  const candidate = validateCandidate(
    { fileName: file.name, mimeType: file.type, sizeBytes: file.size },
    mode,
    inputLimit
  );
  if (!candidate.valid) throw new Error(candidate.error);

  const signature = mediaSignature(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  if (file.type === "text/plain" && !signature) {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      throw new Error("Choose a valid UTF-8 text file.");
    }
    if (!isPlainText(text)) throw new Error("Choose a valid UTF-8 text file.");
  } else if (signature !== file.type) {
    throw new Error("The file contents do not match the selected format. Choose a valid file.");
  }

  const optimized = image ? await optimizeImage(file).catch(() => null) : null;
  if (optimized && decodedBase64Bytes(optimized.base64Data) <= maxBytes) return optimized;
  if (file.size > maxBytes) throw new Error(fileLimitMessage(file.type, maxBytes));
  return readFileAsBase64(file);
}
