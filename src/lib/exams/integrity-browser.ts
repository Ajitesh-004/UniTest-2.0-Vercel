import type { IntegrityEvent } from "./integrity-contracts";

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => void;
};
type FullscreenRoot = HTMLElement & { webkitRequestFullscreen?: () => void };
const fullscreenEvents = ["fullscreenchange", "webkitfullscreenchange"] as const;
const fullscreenErrors = ["fullscreenerror", "webkitfullscreenerror"] as const;
export type IntegrityPhase = "preflight" | "initializing" | "active" | "terminating" | "finalized" | "cleanup" | "blocked";

export function examFullscreenConfirmed(doc: FullscreenDocument = document) {
  return (doc.fullscreenElement ?? doc.webkitFullscreenElement) === doc.documentElement;
}

export function examCapabilityError(doc: FullscreenDocument = document) {
  const root: FullscreenRoot = doc.documentElement;
  const standard = typeof root.requestFullscreen === "function" && doc.fullscreenEnabled !== false;
  const legacy = typeof root.webkitRequestFullscreen === "function" && doc.webkitFullscreenEnabled !== false;
  if ((!standard && !legacy) || !("visibilityState" in doc) || !("onvisibilitychange" in doc)) {
    return "This browser setup cannot provide element fullscreen and visibility monitoring. Use a supported browser and device.";
  }
  return null;
}

export async function enterExamFullscreen(doc: FullscreenDocument = document) {
  const unsupported = examCapabilityError(doc);
  if (unsupported) throw new Error(unsupported);
  if (doc.visibilityState !== "visible") throw new Error("Open the examination tab before starting.");
  if (examFullscreenConfirmed(doc)) return;
  const root: FullscreenRoot = doc.documentElement;
  await new Promise<void>((resolve, reject) => {
    function cleanup() {
      clearTimeout(timer);
      for (const name of fullscreenEvents) doc.removeEventListener(name, changed);
      for (const name of fullscreenErrors) doc.removeEventListener(name, denied);
    }
    function changed() {
      if (!examFullscreenConfirmed(doc)) return;
      cleanup();
      resolve();
    }
    function denied() {
      cleanup();
      reject(new Error("Fullscreen could not be confirmed. Allow fullscreen and try again."));
    }
    for (const name of fullscreenEvents) doc.addEventListener(name, changed);
    for (const name of fullscreenErrors) doc.addEventListener(name, denied);
    const timer = setTimeout(denied, 2_500);
    try {
      // Run the request synchronously within the initiating click.
      if (typeof root.requestFullscreen === "function" && doc.fullscreenEnabled !== false) {
        void root.requestFullscreen().then(changed, denied);
      } else {
        root.webkitRequestFullscreen?.();
        changed();
      }
    } catch { denied(); }
  });
}

export function exitExamFullscreen(doc: FullscreenDocument = document) {
  if (!examFullscreenConfirmed(doc)) return;
  try {
    if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => {});
    else doc.webkitExitFullscreen?.();
  } catch { /* Navigation may already have exited fullscreen. */ }
}

export function createIntegrityMonitor(options: {
  doc: FullscreenDocument;
  window: Pick<Window, "addEventListener" | "removeEventListener">;
  inScope: (event: Event) => boolean;
  onViolation: (event: IntegrityEvent) => void;
  onBlocked: () => void;
}) {
  const { doc, window, inScope, onViolation, onBlocked } = options;
  const clipboard = ["copy", "cut", "paste"] as const;
  let phase: IntegrityPhase = "initializing";
  function detach() {
    for (const name of fullscreenEvents) doc.removeEventListener(name, onFullscreen);
    for (const name of clipboard) doc.removeEventListener(name, onClipboard, true);
    doc.removeEventListener("visibilitychange", onVisibility);
    doc.removeEventListener("contextmenu", onContextMenu, true);
    doc.removeEventListener("keydown", onPrint, true);
    window.removeEventListener("pagehide", onPageHide);
  }
  function terminate() {
    if (phase !== "active") return false;
    phase = "terminating";
    detach();
    return true;
  }
  function qualify(event: IntegrityEvent) {
    if (terminate()) onViolation(event);
  }
  function onFullscreen() { if (!examFullscreenConfirmed(doc)) qualify("fullscreen_exit"); }
  function onVisibility() { if (doc.visibilityState === "hidden") qualify("hidden"); }
  function onClipboard(event: Event) {
    if (!inScope(event)) return;
    event.preventDefault();
    qualify(event.type as typeof clipboard[number]);
  }
  function onContextMenu(event: Event) { event.preventDefault(); }
  function onPrint(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p" && inScope(event)) event.preventDefault();
  }
  function onPageHide() {
    if (!terminate()) return;
    phase = "blocked";
    onBlocked();
  }
  return {
    get phase() { return phase; },
    arm() {
      if (phase !== "initializing" || !examFullscreenConfirmed(doc) || doc.visibilityState !== "visible") return false;
      phase = "active";
      for (const name of fullscreenEvents) doc.addEventListener(name, onFullscreen);
      for (const name of clipboard) doc.addEventListener(name, onClipboard, true);
      doc.addEventListener("visibilitychange", onVisibility);
      doc.addEventListener("contextmenu", onContextMenu, true);
      doc.addEventListener("keydown", onPrint, true);
      window.addEventListener("pagehide", onPageHide);
      return true;
    },
    terminate,
    finalize() { phase = "finalized"; detach(); },
    cleanup() { phase = "cleanup"; detach(); },
  };
}
