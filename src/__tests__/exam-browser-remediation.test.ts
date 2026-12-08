import sharp from "sharp";
import { crc32 } from "node:zlib";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { prepareExamAttachment } from "@/lib/exams/prepare-attachment";
import { verifyExamOrigin } from "@/lib/exams/student-api";
import { middleware } from "@/middleware";

it("fully decodes exam images, applies orientation and strips metadata", async () => {
  const jpeg = await sharp({ create: { width: 80, height: 30, channels: 3, background: "#222222" } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const input = { writerKey: crypto.randomUUID(), leaseEpoch: 1, expectedRevision: 0, questionId: "written",
    file: { mimeType: "image/jpeg" as const, base64Data: jpeg.toString("base64") } };
  const result = await prepareExamAttachment(input);
  expect(result.file?.mimeType).toBe("image/webp");
  const metadata = await sharp(Buffer.from(result.file!.base64Data, "base64")).metadata();
  expect(metadata).toMatchObject({ width: 30, height: 80, format: "webp" });
  expect(metadata.exif).toBeUndefined();
  const broken = Buffer.concat([jpeg.subarray(0, Math.floor(jpeg.length * 0.8)), jpeg.subarray(-2)]);
  await expect(prepareExamAttachment({ ...input, file: { ...input.file, base64Data: broken.toString("base64") } }))
    .rejects.toMatchObject({ code: "EXAM_ATTACHMENT_INVALID" });
});

it("requires same-origin request evidence for examination mutations", () => {
  const url = "http://localhost:3000/api/exams/student/attempts/example";
  const request = (headers?: Record<string, string>) => new Request(url, { method: "POST", headers });
  expect(() => verifyExamOrigin(request())).toThrow();
  expect(() => verifyExamOrigin(request({ origin: "https://example.test" }))).toThrow();
  expect(() => verifyExamOrigin(request({ origin: "http://localhost:3000" }))).not.toThrow();
  expect(() => verifyExamOrigin(request({ referer: "http://localhost:3000/assigned-exams" }))).not.toThrow();
});

it("bounds concurrent canonicalization, maximum-size and high-pixel synthetic images", async () => {
  const bytes = 2 * 1024 * 1024;
  const base = { writerKey: crypto.randomUUID(), leaseEpoch: 1, expectedRevision: 0, questionId: "written" };
  const render = (width: number, height: number) => sharp(Buffer.from(
    `<svg width="${width}" height="${height}"><rect width="100%" height="100%" fill="white"/><path d="M20 40 Q55 15 90 55 L132 34 M20 78 L126 91" fill="none" stroke="#172554" stroke-width="4"/></svg>`,
  ));
  const png = await render(1280, 960).png().toBuffer();
  const jpeg = await render(1280, 960).jpeg().toBuffer();
  const webp = await render(1280, 960).webp().toBuffer();
  const large = await render(4000, 3000).png().toBuffer();
  const chunk = Buffer.alloc(bytes - png.length);
  chunk.writeUInt32BE(chunk.length - 12);
  // Pad the fixture to the upload boundary with a private ancillary PNG chunk.
  chunk.write("raNd", 4, "ascii");
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const exact = Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
  const prepare = (mimeType: "image/png" | "image/jpeg" | "image/webp", content: Buffer) => prepareExamAttachment({
    ...base, file: { mimeType, base64Data: content.toString("base64") },
  });
  const measurements = [];
  for (const [label, mime, content] of [
    ["png", "image/png", png], ["jpeg", "image/jpeg", jpeg], ["webp", "image/webp", webp],
    ["max-input", "image/png", exact], ["12-megapixels", "image/png", large],
  ] as const) {
    const start = performance.now();
    const result = await prepare(mime, content);
    const output = Buffer.from(result.file!.base64Data, "base64");
    const metadata = await sharp(output).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.width).toBeLessThanOrEqual(2400);
    expect(output.length).toBeLessThanOrEqual(bytes);
    measurements.push({ label, inputBytes: content.length, outputBytes: output.length,
      ms: Math.round(performance.now() - start), rssBytes: process.memoryUsage.rss() });
  }
  await expect(prepare("image/png", Buffer.concat([exact, Buffer.from([0])]))).rejects.toMatchObject({ code: "EXAM_ATTACHMENT_INVALID" });
  const burst = await Promise.allSettled(Array.from({ length: 4 }, () => prepare("image/png", large)));
  expect(burst.filter(item => item.status === "fulfilled")).toHaveLength(2);
  for (const item of burst) if (item.status === "rejected") expect(item.reason).toMatchObject({ code: "EXAM_ATTACHMENT_BUSY" });
  if (process.env.UNITEST_BENCH_MEDIA === "1") console.log("BENCH_ATTACHMENT " + JSON.stringify(measurements));
}, 20_000);

it("blocks the exam page before rendering in hosted builds and allows the disposable page", () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("K_SERVICE", undefined);
  vi.stubEnv("DB_PROVIDER", "postgres");
  vi.stubEnv("DATABASE_URL", "postgresql://fixture@127.0.0.1:1/unitest_fixture");
  vi.stubEnv("UNITEST_LOCAL_EXAM_PUBLICATION", "1");
  try {
    const request = new NextRequest("http://127.0.0.1:3437/assigned-exams");
    expect(middleware(request).headers.get("x-middleware-next")).toBe("1");
    vi.stubEnv("VERCEL_ENV", "preview");
    const response = middleware(request);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toMatch(/private, no-store/);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("requires the disposable role, database port and local artifact for production-mode examination testing", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("K_SERVICE", undefined);
  vi.stubEnv("DB_PROVIDER", "postgres");
  vi.stubEnv("DATABASE_URL", "postgresql://exam_runtime@127.0.0.1:5439/unitest_exam_wire");
  vi.stubEnv("UNITEST_LOCAL_EXAM_PUBLICATION", "1");
  vi.stubEnv("UNITEST_DISPOSABLE_WIRE", "1");
  vi.stubEnv("UNITEST_EXAM_FIXTURE_START", "1");
  vi.stubEnv("UNITEST_WIRE_DATABASE_PORT", "5439");
  vi.stubEnv("UNITEST_EXAM_FIXTURE_BUILD", "0");
  try {
    const request = new NextRequest("http://127.0.0.1:3437/assigned-exams");
    expect(middleware(request).status).toBe(404);
    vi.stubEnv("UNITEST_EXAM_FIXTURE_BUILD", "1");
    expect(middleware(request).headers.get("x-middleware-next")).toBe("1");
    expect(middleware(new NextRequest("https://fixture.example.test/assigned-exams")).status).toBe(404);
    vi.stubEnv("K_SERVICE", "fixture-hosted-service");
    expect(middleware(request).status).toBe(404);
    vi.stubEnv("K_SERVICE", undefined);
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(middleware(request).status).toBe(404);
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("UNITEST_WIRE_DATABASE_PORT", "5440");
    expect(middleware(request).status).toBe(404);
  } finally {
    vi.unstubAllEnvs();
  }
});
