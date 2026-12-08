import "server-only";
import { mediaSignature } from "@/lib/assessments/upload-policy";
import { EXAM_ATTACHMENT_BYTES } from "./recovery-contracts";

export function validateExamImage(file: { mimeType: string; base64Data: string }) {
  const encoded = file.base64Data;
  if (encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  const data = Buffer.from(encoded, "base64");
  if (!data.length || data.length > EXAM_ATTACHMENT_BYTES || data.toString("base64") !== encoded ||
      mediaSignature(data) !== file.mimeType) return null;
  const size = imageDimensions(data, file.mimeType);
  if (!size || size[0] < 1 || size[1] < 1 || size[0] > 4096 || size[1] > 4096 || size[0] * size[1] > 12_000_000) return null;
  return data;
}

function imageDimensions(data: Buffer, type: string): [number, number] | null {
  if (type === "image/png") {
    if (data.length < 33 || data.readUInt32BE(8) !== 13 || data.toString("ascii", 12, 16) !== "IHDR") return null;
    if (data.toString("ascii", data.length - 8, data.length - 4) !== "IEND") return null;
    return [data.readUInt32BE(16), data.readUInt32BE(20)];
  }
  if (type === "image/webp") {
    if (data.length < 30 || data.readUInt32LE(4) + 8 !== data.length) return null;
    const chunk = data.toString("ascii", 12, 16);
    if (chunk === "VP8X" && data.readUInt32LE(16) === 10) {
      if (data[20]! & 2) return null; // Single-frame handwritten images.
      return [data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1];
    }
    if (chunk === "VP8L" && data[20] === 0x2f) {
      const bits = data.readUInt32LE(21);
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
    if (chunk === "VP8 " && data[23] === 0x9d && data[24] === 1 && data[25] === 0x2a) {
      return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff];
    }
    return null;
  }
  if (type !== "image/jpeg" || data.length < 16 || data.readUInt16BE(data.length - 2) !== 0xffd9) return null;
  for (let i = 2; i + 8 < data.length;) {
    if (data[i++] !== 0xff) return null;
    while (data[i] === 0xff) i++;
    if (i + 7 >= data.length) return null;
    const marker = data[i++]!;
    if (marker === 0xda || marker === 0xd9) return null;
    const length = data.readUInt16BE(i);
    if (length < 2 || i + length > data.length) return null;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) return [data.readUInt16BE(i + 5), data.readUInt16BE(i + 3)];
    i += length;
  }
  return null;
}
