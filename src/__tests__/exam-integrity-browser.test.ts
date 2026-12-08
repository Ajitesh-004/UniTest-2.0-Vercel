import { describe, expect, it, vi } from "vitest";
import { createIntegrityMonitor, enterExamFullscreen, examCapabilityError } from "@/lib/exams/integrity-browser";
import { deliverExamIncident } from "@/lib/exams/integrity-delivery";
import { integrityIncidentSchema, integrityStartSchema } from "@/lib/exams/integrity-contracts";
import { randomUUID } from "node:crypto";

function fixture(inScope = (event: Event) => !event.defaultPrevented) {
  const doc = Object.assign(new EventTarget(), {
    fullscreenElement: null as object | null, fullscreenEnabled: true, visibilityState: "visible",
    onvisibilitychange: null, documentElement: { requestFullscreen: vi.fn<() => Promise<void>>() },
  });
  // Node's EventTarget requires the object form to remove a capture listener.
  const remove = doc.removeEventListener.bind(doc);
  doc.removeEventListener = (type, listener, options) =>
    remove(type, listener, typeof options === "boolean" ? { capture: options } : options);
  const target = new EventTarget();
  const fullscreen = () => { doc.fullscreenElement = doc.documentElement; };
  const onViolation = vi.fn();
  const onBlocked = vi.fn();
  const monitor = createIntegrityMonitor({
    doc: doc as unknown as Document, window: target, inScope,
    onViolation, onBlocked,
  });
  return { doc, target, fullscreen, monitor, onViolation, onBlocked };
}

describe("assigned examination browser integrity", () => {
  it("requires actual fullscreen and visibility; permission denial never arms monitoring", async () => {
    const { doc, monitor, fullscreen, onViolation } = fixture();
    doc.documentElement.requestFullscreen.mockRejectedValueOnce(new Error("permission denied"));
    await expect(enterExamFullscreen(doc as unknown as Document)).rejects.toThrow("could not be confirmed");
    expect(monitor.arm()).toBe(false);
    doc.dispatchEvent(new Event("fullscreenchange"));
    expect(onViolation).not.toHaveBeenCalled();
    doc.documentElement.requestFullscreen.mockImplementationOnce(async () => {
      fullscreen();
      doc.dispatchEvent(new Event("fullscreenchange"));
    });
    await enterExamFullscreen(doc as unknown as Document);
    expect(monitor.arm()).toBe(true);
    expect(monitor.arm()).toBe(false);
  });

  it("blocks unsupported fullscreen and a hidden preflight document", async () => {
    const { doc } = fixture();
    doc.fullscreenEnabled = false;
    expect(examCapabilityError(doc as unknown as Document)).toMatch(/cannot provide/);
    await expect(enterExamFullscreen(doc as unknown as Document)).rejects.toThrow("supported browser");
    doc.fullscreenEnabled = true;
    doc.visibilityState = "hidden";
    await expect(enterExamFullscreen(doc as unknown as Document)).rejects.toThrow("Open the examination tab");
    expect(doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
  });

  it("deduplicates correlated fullscreen and visibility changes across one armed lifecycle", () => {
    const { doc, fullscreen, monitor, onViolation } = fixture();
    fullscreen();
    expect(monitor.arm()).toBe(true);
    doc.fullscreenElement = null;
    doc.dispatchEvent(new Event("fullscreenchange"));
    doc.dispatchEvent(new Event("webkitfullscreenchange"));
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(monitor.phase).toBe("terminating");
    expect(onViolation.mock.calls).toEqual([["fullscreen_exit"]]);
  });

  it.each(["copy", "cut", "paste"] as const)("prevents scoped %s and submits only once", eventName => {
    const { doc, fullscreen, monitor, onViolation } = fixture();
    fullscreen();
    monitor.arm();
    const clipboard = new Event(eventName, { cancelable: true });
    expect(doc.dispatchEvent(clipboard)).toBe(false);
    expect(clipboard.defaultPrevented).toBe(true);
    doc.dispatchEvent(new Event(eventName));
    expect(onViolation.mock.calls).toEqual([[eventName]]);
  });

  it("ignores blur, Print Screen, layout changes and context menus, then catches hidden", () => {
    const { doc, target, fullscreen, monitor, onViolation } = fixture();
    fullscreen();
    monitor.arm();
    const rightClick = new Event("contextmenu", { cancelable: true });
    doc.dispatchEvent(rightClick);
    expect(rightClick.defaultPrevented).toBe(true);
    for (const type of ["blur", "focus", "resize", "orientationchange", "offline"]) target.dispatchEvent(new Event(type));
    const screenshot = Object.assign(new Event("keydown", { cancelable: true }), { key: "PrintScreen" });
    doc.dispatchEvent(screenshot);
    expect(screenshot.defaultPrevented).toBe(false);
    expect(onViolation).not.toHaveBeenCalled();
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(onViolation.mock.calls).toEqual([["hidden"]]);
  });

  it("disarms normal submission and blocks pagehide continuation without an incident", () => {
    const first = fixture();
    first.fullscreen();
    first.monitor.arm();
    expect(first.monitor.terminate()).toBe(true);
    first.monitor.finalize();
    first.doc.fullscreenElement = null;
    first.doc.dispatchEvent(new Event("fullscreenchange"));
    first.monitor.cleanup();
    expect(first.onViolation).not.toHaveBeenCalled();
    const second = fixture();
    second.fullscreen();
    second.monitor.arm();
    second.target.dispatchEvent(new Event("pagehide"));
    expect(second.monitor.phase).toBe("blocked");
    expect(second.onBlocked).toHaveBeenCalledTimes(1);
    expect(second.monitor.arm()).toBe(false);
    expect(second.onViolation).not.toHaveBeenCalled();
  });

  it("suppresses document context menus outside exam questions only while armed, without submitting", () => {
    const { doc, fullscreen, monitor, onViolation } = fixture(() => false);
    const click = () => doc.dispatchEvent(new Event("contextmenu", { cancelable: true }));
    expect(click()).toBe(true);
    fullscreen();
    expect(monitor.arm()).toBe(true);
    expect(click()).toBe(false);
    expect(monitor.phase).toBe("active");
    expect(onViolation).not.toHaveBeenCalled();
    monitor.terminate();
    expect(click()).toBe(true);
  });

  it("bounds retry attempts and can recover a confirmed receipt after a lost response", async () => {
    const signal = new AbortController().signal;
    const report = vi.fn().mockRejectedValue(new Error("offline"));
    const recover = vi.fn().mockResolvedValue(null);
    const wait = vi.fn().mockResolvedValue(undefined);
    const options = { report, recover, wait, signal, isPermanent: () => false };
    expect(await deliverExamIncident(options)).toBeNull();
    expect(report).toHaveBeenCalledTimes(4);
    expect(recover).toHaveBeenCalledTimes(4);
    expect(wait.mock.calls).toEqual([[700], [1_800], [3_500]]);
    recover.mockResolvedValueOnce({ attemptId: "fixture" });
    expect(await deliverExamIncident(options)).toEqual({ attemptId: "fixture" });
    expect(report).toHaveBeenCalledTimes(5);
  });

  it("rejects arbitrary classification, clipboard data and invalid preflight assertions", () => {
    const event = { writerKey: randomUUID(), leaseEpoch: 1, clientEventId: randomUUID(), event: "copy" };
    expect(integrityIncidentSchema.safeParse(event).success).toBe(true);
    for (const data of [{ ...event, classification: "cheating" }, { ...event, clipboard: "text" }, { ...event, event: "blur" }]) {
      expect(integrityIncidentSchema.safeParse(data).success).toBe(false);
    }
    const start = { classroomId: "fixture", consentId: randomUUID(), startKey: randomUUID(), writerKey: randomUUID() };
    expect(integrityStartSchema.safeParse(start).success).toBe(false);
    expect(integrityStartSchema.safeParse({ ...start, preflight: { rulesVersion: 1, fullscreenConfirmed: true, visible: true } }).success).toBe(true);
    expect(integrityStartSchema.safeParse({ ...start, preflight: { rulesVersion: 1, fullscreenConfirmed: false, visible: true } }).success).toBe(false);
  });
});
