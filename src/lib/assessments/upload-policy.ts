const MIB = 1024 * 1024;

export interface UploadLimits {
  documentBytes: number;
  handwrittenBytes: number;
  requestBytes: number;
}

export const VERCEL_UPLOAD_LIMITS: UploadLimits = {
  documentBytes: 3 * MIB,
  handwrittenBytes: 2 * MIB,
  // Leave 150,000 bytes below the standard 4.5 MB function limit.
  requestBytes: 4_350_000,
};

export const NODE_UPLOAD_LIMITS: UploadLimits = {
  documentBytes: 15 * MIB,
  handwrittenBytes: 10 * MIB,
  requestBytes: 28 * MIB,
};

export const HANDWRITTEN_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const DOCUMENT_MIME_TYPES = ["application/pdf", ...HANDWRITTEN_MIME_TYPES, "text/plain"] as const;
export type UploadMode = "document" | "handwritten";

export function fileLimit(limits: UploadLimits, mode: UploadMode) {
  return mode === "handwritten" ? limits.handwrittenBytes : limits.documentBytes;
}

export function formatUploadBytes(bytes: number) {
  return `${bytes.toLocaleString("en-US")} bytes`;
}

export function fileLimitMessage(mimeType: string, maxBytes: number) {
  const advice = mimeType === "application/pdf"
    ? "Choose a smaller PDF or split it into sections."
    : mimeType.startsWith("image/")
      ? "Choose a smaller image or crop unused margins."
      : "Choose a smaller text file.";
  return `This file exceeds the ${formatUploadBytes(maxBytes)} limit. ${advice}`;
}

export const OVERSIZED_REQUEST_MESSAGE =
  "The request is too large. Remove or replace an attachment with a smaller file. For PDFs, you can upload a smaller section.";

// Call with standard padded Base64, without a data URL prefix.
export function decodedBase64Bytes(data: string) {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

export function mediaSignature(bytes: Uint8Array) {
  const matches = (signature: number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte);
  if (matches([37, 80, 68, 70, 45])) return "application/pdf";
  if (matches([137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (matches([255, 216, 255])) return "image/jpeg";
  if (matches([82, 73, 70, 70]) && matches([87, 69, 66, 80], 8)) return "image/webp";
  return null;
}

export function isPlainText(text: string) {
  return !/[\u0000-\u0008\u000e-\u001f\u007f]/u.test(text);
}
