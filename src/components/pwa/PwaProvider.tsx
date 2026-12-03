"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  CheckCircle2,
  Download,
  Monitor,
  Share,
  Smartphone,
  X,
} from "lucide-react";
import { UniTestLogo } from "@/components/brand/UniTestLogo";
import { Button } from "@/components/ui/Primitives";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";

export const PWA_INSTALLED_STORAGE_KEY = "unitest_pwa_installed_v1";
export const PWA_BANNER_DISMISSED_STORAGE_KEY = "unitest_pwa_banner_dismissed_v1";

export type BrowserInstallKind =
  | "native_prompt"
  | "ios_safari"
  | "macos_safari"
  | "chromium_menu"
  | "unsupported";

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: "accepted" | "dismissed";
    platform: string;
  }>;
  prompt(): Promise<void>;
}

interface PwaContextValue {
  hydrated: boolean;
  isStandalone: boolean;
  isInstalledKnown: boolean;
  canInstallPrompt: boolean;
  isIosDevice: boolean;
  browserInstallKind: BrowserInstallKind;
  isInstallSupportedBrowser: boolean;
  isBannerDismissed: boolean;
  dismissBanner: () => void;
  requestInstall: () => Promise<
    "accepted" | "dismissed" | "manual_guide_opened" | "already_installed"
  >;
}

const PwaContext = createContext<PwaContextValue>({
  hydrated: false,
  isStandalone: false,
  isInstalledKnown: false,
  canInstallPrompt: false,
  isIosDevice: false,
  browserInstallKind: "chromium_menu",
  isInstallSupportedBrowser: false,
  isBannerDismissed: false,
  dismissBanner: () => {},
  requestInstall: async () => "already_installed",
});

export function detectStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    nav.standalone === true
  );
}

export function classifyBrowserInstallCapability(params: {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  hasBeforeInstallPrompt: boolean;
}): BrowserInstallKind {
  if (params.hasBeforeInstallPrompt) {
    return "native_prompt";
  }

  const ua = params.userAgent || "";
  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (params.platform === "MacIntel" && (params.maxTouchPoints ?? 0) > 1);

  if (isIOS) {
    return "ios_safari";
  }

  const isMacSafari =
    /Macintosh|Mac OS X/i.test(ua) &&
    /Safari/i.test(ua) &&
    !/Chrome|Chromium|CriOS|Edg|OPR|Brave|Firefox|FxiOS/i.test(ua);

  if (isMacSafari) {
    return "macos_safari";
  }

  const isChromiumFamily =
    /Chrome|Chromium|Edg|Brave|SamsungBrowser|OPR/i.test(ua) &&
    !/Firefox|FxiOS/i.test(ua);

  if (isChromiumFamily) {
    return "chromium_menu";
  }

  return "unsupported";
}

export function PwaProvider({ children }: { children: React.ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [persistedInstalled, setPersistedInstalled] = useState(false);
  const [isBannerDismissed, setIsBannerDismissed] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [uaInfo, setUaInfo] = useState<{
    userAgent: string;
    platform: string;
    maxTouchPoints: number;
  }>({ userAgent: "", platform: "", maxTouchPoints: 0 });

  useEffect(() => {
    const standaloneNow = detectStandaloneDisplay();
    setIsStandalone(standaloneNow);
    setUaInfo({
      userAgent: window.navigator.userAgent || "",
      platform: window.navigator.platform || "",
      maxTouchPoints: window.navigator.maxTouchPoints || 0,
    });

    try {
      if (window.localStorage.getItem(PWA_INSTALLED_STORAGE_KEY) === "true") {
        setPersistedInstalled(true);
      }
      if (
        window.localStorage.getItem(PWA_BANNER_DISMISSED_STORAGE_KEY) === "true"
      ) {
        setIsBannerDismissed(true);
      }
    } catch {
      // Ignore storage access restrictions
    }

    setHydrated(true);

    // Register Service Worker safely over HTTPS or localhost without blocking initial load
    if (
      "serviceWorker" in navigator &&
      (window.location.protocol === "https:" ||
        window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1")
    ) {
      const registerSw = () => {
        navigator.serviceWorker
          .register("/sw.js", { scope: "/", updateViaCache: "none" })
          .catch(() => {
            // Non-fatal in restricted browser contexts
          });
      };

      if (document.readyState === "complete") {
        registerSw();
      } else {
        window.addEventListener("load", registerSw, { once: true });
      }
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      // Browser firing beforeinstallprompt confirms the PWA is not currently installed
      setPersistedInstalled(false);
      try {
        window.localStorage.removeItem(PWA_INSTALLED_STORAGE_KEY);
      } catch {
        // Ignore
      }
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(detectStandaloneDisplay());
      setPersistedInstalled(true);
      setGuideOpen(false);
      try {
        window.localStorage.setItem(PWA_INSTALLED_STORAGE_KEY, "true");
      } catch {
        // Ignore
      }
    };

    const mediaQuery = window.matchMedia("(display-mode: standalone)");
    const handleDisplayModeChange = (ev: MediaQueryListEvent) => {
      setIsStandalone(ev.matches);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);
    mediaQuery.addEventListener("change", handleDisplayModeChange);

    return () => {
      window.removeEventListener(
        "beforeinstallprompt",
        handleBeforeInstallPrompt
      );
      window.removeEventListener("appinstalled", handleAppInstalled);
      mediaQuery.removeEventListener("change", handleDisplayModeChange);
    };
  }, []);

  const browserInstallKind = useMemo(
    () =>
      classifyBrowserInstallCapability({
        userAgent: uaInfo.userAgent,
        platform: uaInfo.platform,
        maxTouchPoints: uaInfo.maxTouchPoints,
        hasBeforeInstallPrompt: Boolean(deferredPrompt),
      }),
    [uaInfo, deferredPrompt]
  );

  const isInstalledKnown = isStandalone || persistedInstalled;
  const isIosDevice = browserInstallKind === "ios_safari";
  const isInstallSupportedBrowser = browserInstallKind !== "unsupported";

  const dismissBanner = useCallback(() => {
    setIsBannerDismissed(true);
    try {
      window.localStorage.setItem(PWA_BANNER_DISMISSED_STORAGE_KEY, "true");
    } catch {
      // Ignore storage errors
    }
  }, []);

  const requestInstall = useCallback(async () => {
    if (isInstalledKnown) {
      return "already_installed" as const;
    }

    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      if (choice.outcome === "accepted") {
        setPersistedInstalled(true);
        try {
          window.localStorage.setItem(PWA_INSTALLED_STORAGE_KEY, "true");
        } catch {
          // Ignore
        }
        return "accepted" as const;
      }
      return "dismissed" as const;
    }

    // User-initiated fallback instruction modal (iOS Safari, macOS Safari, or Chromium menu)
    setGuideOpen(true);
    return "manual_guide_opened" as const;
  }, [deferredPrompt, isInstalledKnown]);

  const value = useMemo<PwaContextValue>(
    () => ({
      hydrated,
      isStandalone,
      isInstalledKnown,
      canInstallPrompt: Boolean(deferredPrompt) && !isInstalledKnown,
      isIosDevice: isIosDevice && !isInstalledKnown,
      browserInstallKind,
      isInstallSupportedBrowser,
      isBannerDismissed,
      dismissBanner,
      requestInstall,
    }),
    [
      hydrated,
      isStandalone,
      isInstalledKnown,
      deferredPrompt,
      isIosDevice,
      browserInstallKind,
      isInstallSupportedBrowser,
      isBannerDismissed,
      dismissBanner,
      requestInstall,
    ]
  );

  return (
    <PwaContext.Provider value={value}>
      {children}

      {/* User-initiated installation helper dialog (never opens automatically) */}
      {guideOpen && !isInstalledKnown && (
        <Modal
          aria-labelledby="pwa-install-guide-title"
          onClose={() => setGuideOpen(false)}
          className="rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 shadow-xl sm:p-6 dark:border-slate-800 dark:bg-navy-900 dark:text-slate-100"
        >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <UniTestLogo showWordmark={false} size="sm" />
                <div>
                  <h2
                    id="pwa-install-guide-title"
                    className="text-base font-bold text-slate-900 dark:text-white"
                  >
                    {browserInstallKind === "ios_safari"
                      ? "Install UniTest on iPhone or iPad"
                      : browserInstallKind === "macos_safari"
                      ? "Install UniTest on Mac"
                      : "Install the UniTest App"}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Launch directly from your home screen or desktop
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                aria-label="Close installation instructions"
                data-dialog-initial-focus
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {browserInstallKind === "ios_safari" ? (
              <ol className="mt-4 list-decimal space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 pl-8 text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                <li>
                  Tap the <strong>Share</strong> button{" "}
                  <Share className="inline h-3.5 w-3.5 text-indigo-500" /> in
                  Safari&apos;s address or bottom toolbar.
                </li>
                <li>
                  Scroll down and tap <strong>Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong>Add</strong> in the top-right corner to finish.
                </li>
              </ol>
            ) : browserInstallKind === "macos_safari" ? (
              <ol className="mt-4 list-decimal space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 pl-8 text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                <li>
                  Open <strong>File</strong> in the Safari menu bar at the top
                  of your screen.
                </li>
                <li>
                  Choose <strong>Add to Dock…</strong> and click{" "}
                  <strong>Add</strong>.
                </li>
              </ol>
            ) : browserInstallKind === "chromium_menu" ? (
              <ol className="mt-4 list-decimal space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 pl-8 text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                <li>
                  Click the <strong>Install UniTest</strong> icon in your
                  browser&apos;s address bar, or open the browser menu (
                  <strong>⋮</strong> / <strong>⋯</strong>).
                </li>
                <li>
                  Select <strong>Install UniTest</strong> (or{" "}
                  <strong>Cast, save, and share → Install page as app</strong>).
                </li>
              </ol>
            ) : (
              <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                Direct app installation is not supported in this browser. Open
                UniTest in <strong>Google Chrome</strong>,{" "}
                <strong>Microsoft Edge</strong>, <strong>Android Chrome</strong>
                , or <strong>Safari</strong> to install it on your device.
              </div>
            )}

            <p className="mt-3 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              Note: An active internet connection is required for account
              sign-in, saved progress, and AI assessment &amp; tutoring
              features.
            </p>

            <div className="mt-5 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setGuideOpen(false)}
              >
                Done
              </Button>
            </div>
        </Modal>
      )}
    </PwaContext.Provider>
  );
}

export function usePwa() {
  return useContext(PwaContext);
}

export type PwaInstallActionVariant =
  | "navbar"
  | "mobile-icon"
  | "mobile-menu"
  | "hero"
  | "compact"
  | "settings";

/**
 * Shared PWA installation button & Settings card.
 * Automatically hides interactive triggers when running in installed standalone mode
 * or on browsers that do not support PWA installation, while keeping accurate guidance in Settings.
 */
export function PwaInstallAction({
  variant = "compact",
  className,
  onActionComplete,
}: {
  variant?: PwaInstallActionVariant;
  className?: string;
  onActionComplete?: () => void;
}) {
  const {
    hydrated,
    isStandalone,
    isInstalledKnown,
    canInstallPrompt,
    isIosDevice,
    browserInstallKind,
    isInstallSupportedBrowser,
    requestInstall,
  } = usePwa();

  if (variant === "settings") {
    return (
      <div
        className={cn(
          "rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/60",
          className
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
              <Smartphone className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <span>Install UniTest App (Desktop &amp; Mobile)</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
              {isStandalone || isInstalledKnown
                ? "UniTest is installed on this device. Launch it anytime from your home screen, app launcher, or dock."
                : browserInstallKind === "unsupported"
                ? "Direct app installation is not supported in this browser. Open UniTest in Chrome, Edge, Android Chrome, or Safari (Add to Home Screen / Add to Dock) to install it."
                : isIosDevice
                ? "On iPhone or iPad Safari, tap Share and choose 'Add to Home Screen' to install UniTest."
                : "Add UniTest to your desktop or mobile home screen for quick one-tap access. An active internet connection is required for sign-in and AI features."}
            </p>
          </div>

          {hydrated && (isStandalone || isInstalledKnown) ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Installed
            </span>
          ) : hydrated && isInstallSupportedBrowser ? (
            <Button
              type="button"
              variant={canInstallPrompt ? "primary" : "outline"}
              size="sm"
              onClick={() => void requestInstall()}
            >
              <Download className="h-3.5 w-3.5" />
              <span>Install App</span>
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  // All non-Settings button variants hide cleanly before hydration, when already installed, or on unsupported browsers
  if (!hydrated || isInstalledKnown || !isInstallSupportedBrowser) {
    return null;
  }

  const handleClick = async () => {
    onActionComplete?.();
    await requestInstall();
  };

  if (variant === "navbar") {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void handleClick()}
        className={cn("border-indigo-200/90 dark:border-slate-700", className)}
        aria-label="Install UniTest app"
      >
        <Download className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
        <span>Install App</span>
      </Button>
    );
  }

  if (variant === "mobile-icon") {
    return (
      <button
        type="button"
        onClick={() => void handleClick()}
        className={cn(
          "inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-indigo-600 transition-colors hover:bg-slate-100 dark:border-slate-800 dark:text-indigo-400 dark:hover:bg-slate-800",
          className
        )}
        aria-label="Install UniTest app"
        title="Install UniTest app"
      >
        <Download className="h-4 w-4" />
      </button>
    );
  }

  if (variant === "mobile-menu") {
    return (
      <Button
        type="button"
        variant="outline"
        size="lg"
        onClick={() => void handleClick()}
        className={cn(
          "w-full justify-center border-indigo-200/90 dark:border-slate-700",
          className
        )}
        aria-label="Install UniTest app"
      >
        <Download className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
        <span>Install App</span>
      </Button>
    );
  }

  if (variant === "hero") {
    return (
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-500 dark:text-slate-400",
          className
        )}
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void handleClick()}
          className="border-indigo-200/90 bg-slate-50/90 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-900/90 dark:hover:border-indigo-500"
          aria-label="Install UniTest app"
        >
          <Download className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
          <span>Install App</span>
        </Button>
        <span className="inline-flex items-center gap-1.5">
          <Monitor className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
          <span>Available on desktop and mobile. No app store required.</span>
        </span>
      </div>
    );
  }

  // Default "compact" variant (Homepage Footer)
  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      className={cn(
        "inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-indigo-500 dark:hover:text-indigo-400",
        className
      )}
      aria-label="Install UniTest app"
    >
      <Download className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
      <span>Install App</span>
    </button>
  );
}

/**
 * Compact, dismissible installation banner for Student and Educator Dashboards.
 * Hidden automatically in standalone mode, after installation, on unsupported browsers,
 * or once dismissed by the user (persisted in localStorage).
 */
export function PwaDashboardBanner({ className }: { className?: string }) {
  const {
    hydrated,
    isInstalledKnown,
    isInstallSupportedBrowser,
    isBannerDismissed,
    dismissBanner,
    requestInstall,
  } = usePwa();

  if (
    !hydrated ||
    isInstalledKnown ||
    !isInstallSupportedBrowser ||
    isBannerDismissed
  ) {
    return null;
  }

  return (
    <div
      role="region"
      aria-label="Install UniTest application"
      className={cn(
        "no-print mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200/80 bg-indigo-50/60 px-4 py-3 text-slate-900 dark:border-indigo-900/60 dark:bg-indigo-950/35 dark:text-slate-100",
        className
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-navy-900 dark:ring-slate-800">
          <Smartphone className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
        </div>
        <div className="min-w-0">
          <p className="text-xs font-bold text-slate-900 dark:text-white sm:text-sm">
            Get the UniTest app
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Access UniTest directly from your home screen.
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void requestInstall()}
          className="border-indigo-300 bg-white hover:bg-indigo-50 dark:border-indigo-800 dark:bg-navy-900 dark:hover:bg-slate-800"
          aria-label="Install UniTest app"
        >
          <Download className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
          <span>Install App</span>
        </Button>
        <button
          type="button"
          onClick={dismissBanner}
          className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          aria-label="Dismiss app installation banner"
          title="Dismiss"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
