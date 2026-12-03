import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as health } from "@/app/api/health/route";
import { UPLOAD_CONFIG } from "@/config";
import { prepareAttachment, validateTotalSubmissionPayloadBytes } from "@/lib/assessments/attachment-validation";
import { decodedBase64Bytes, NODE_UPLOAD_LIMITS, VERCEL_UPLOAD_LIMITS } from "@/lib/assessments/upload-policy";
import { readValidatedJsonBody, validateUploadedFile } from "@/lib/security";
import { SYNTHETIC_PDF, SYNTHETIC_PNG } from "./upload-fixtures";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Direct JSON upload limits", () => {
  it("publishes the same runtime byte limits used by the routes", async () => {
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("MAX_UPLOAD_SIZE_MB", "");
    expect((await (await health()).json()).uploadLimits).toEqual(NODE_UPLOAD_LIMITS);
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("MAX_UPLOAD_SIZE_MB", "15");
    expect((await (await health()).json()).uploadLimits).toEqual(VERCEL_UPLOAD_LIMITS);
    vi.stubEnv("MAX_UPLOAD_SIZE_MB", "1.5");
    expect((await (await health()).json()).uploadLimits).toEqual({
      ...VERCEL_UPLOAD_LIMITS, documentBytes: 1_572_864,
    });
  });

  it.each([-1, 0, 1])("agrees on the wire byte boundary (%i)", async (delta) => {
    vi.stubEnv("VERCEL", "1");
    const limit = VERCEL_UPLOAD_LIMITS.requestBytes;
    const requestData = (text: string) => ({
      answers: [
        { handwrittenImage: { base64Data: SYNTHETIC_PNG }, responseText: "∑π漢字" },
        { handwrittenImage: { base64Data: SYNTHETIC_PNG }, responseText: text },
      ],
      sealedGradingVault: "synthetic-vault",
    });
    const bytes = Buffer.byteLength(JSON.stringify(requestData("")));
    const body = JSON.stringify(requestData("a".repeat(limit + delta - bytes)));
    const req = new Request("http://localhost/", {
      method: "POST", body, headers: { "Content-Length": "5" },
    });
    expect(body.length).toBeLessThan(Buffer.byteLength(body));
    expect(validateTotalSubmissionPayloadBytes(body, limit).valid).toBe(delta <= 0);
    if (delta <= 0) {
      expect((await readValidatedJsonBody(req)).answers).toHaveLength(2);
    } else {
      await expect(readValidatedJsonBody(req)).rejects.toMatchObject({ statusCode: 413 });
    }
  });

  it("accepts the exact raw caps and rejects the next byte in each workflow", () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("MAX_UPLOAD_SIZE_MB", "15");
    for (const { mode, mimeType, bytes, prefix } of [
      { mode: "document", mimeType: "application/pdf", bytes: UPLOAD_CONFIG.maxUploadBytes, prefix: Buffer.from("%PDF-1.7") },
      { mode: "handwritten", mimeType: "image/png", bytes: UPLOAD_CONFIG.maxHandwrittenImageBytes, prefix: Buffer.from(SYNTHETIC_PNG, "base64") },
    ] as const) {
      for (const delta of [0, 1]) {
        const fixture = Buffer.alloc(bytes + delta);
        prefix.copy(fixture);
        const base64Data = fixture.toString("base64");
        expect(decodedBase64Bytes(base64Data)).toBe(fixture.length);
        expect(base64Data.length).toBe(4 * Math.ceil(fixture.length / 3));
        expect(validateUploadedFile({ mimeType, base64Data, mode })).toMatchObject({
          valid: delta === 0, byteLength: fixture.length,
        });
      }
    }
  });

  it("preserves PDF content and canonicalizes legacy image data URLs", () => {
    const pdf = Buffer.from(SYNTHETIC_PDF).toString("base64");
    expect(validateUploadedFile({ mimeType: "application/pdf", base64Data: pdf }))
      .toMatchObject({ valid: true, base64Data: pdf });
    const imageUrl = `data:image/png;base64,${SYNTHETIC_PNG.slice(0, 20)}\r\n${SYNTHETIC_PNG.slice(20)}`;
    expect(validateUploadedFile({ mimeType: "image/png", base64Data: imageUrl, mode: "handwritten" }))
      .toMatchObject({ valid: true, base64Data: SYNTHETIC_PNG });
  });

  it.each([
    ["application/zip", SYNTHETIC_PNG],
    ["application/pdf", SYNTHETIC_PNG],
    ["image/jpeg", SYNTHETIC_PNG],
    ["image/png", `data:image/jpeg;base64,${SYNTHETIC_PNG}`],
    ["image/png", SYNTHETIC_PNG.slice(0, -1)],
    ["image/png", SYNTHETIC_PNG.replace("=", "!")],
    ["image/png", "AAA=AAAA"],
    ["image/png", "iVBORw0KGgp="], // Nonzero unused padding bits.
    ["text/plain", Buffer.from("%PDF-1.7 fake text").toString("base64")],
    ["text/plain", Buffer.from([65, 0, 0xff, 70]).toString("base64")],
  ])("rejects malformed or mismatched data (%#)", (mimeType, base64Data) => {
    expect(validateUploadedFile({ mimeType, base64Data }).valid).toBe(false);
  });
});

describe("Browser attachment preparation", () => {
  it.each([false, true])("preserves the aspect ratio and releases resources with encoder failure = %s", async (encoderFails) => {
    const image = new File([
      Uint8Array.of(255, 216, 255),
      new Uint8Array(900_000),
    ], "camera.jpg", { type: "image/jpeg" });
    const context = { drawImage: vi.fn() };
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
      toDataURL: () => {
        if (encoderFails) throw new Error("Synthetic encoder failure");
        return `data:image/png;base64,${SYNTHETIC_PNG}`;
      },
    };
    class TestImage {
      naturalWidth = 3000;
      naturalHeight = 1500;
      async decode() {}
    }
    class TestFileReader {
      result = "";
      onload?: () => void;
      async readAsDataURL(file: File) {
        this.result = `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`;
        this.onload?.();
      }
    }
    vi.stubGlobal("Image", TestImage);
    vi.stubGlobal("FileReader", TestFileReader);
    vi.stubGlobal("document", { createElement: () => canvas });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:synthetic");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const prepared = await prepareAttachment(image, "handwritten", VERCEL_UPLOAD_LIMITS);
    expect(context.drawImage).toHaveBeenCalledWith(expect.any(TestImage), 0, 0, 2400, 1200);
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:synthetic");
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
    if (encoderFails) {
      expect(prepared.mimeType).toBe("image/jpeg");
      expect(prepared.base64Data).toBe(Buffer.from(await image.arrayBuffer()).toString("base64"));
    } else {
      expect(prepared).toEqual({ fileName: "camera.png", mimeType: "image/png", base64Data: SYNTHETIC_PNG });
    }
  });
});
