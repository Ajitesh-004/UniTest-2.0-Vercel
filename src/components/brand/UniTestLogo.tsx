/* eslint-disable @next/next/no-img-element */
import React from "react";
import { APP_CONFIG } from "@/config";
import { cn } from "@/lib/utils";

export interface UniTestLogoProps {
  className?: string;
  size?: "sm" | "md" | "lg";
  showWordmark?: boolean;
  showTagline?: boolean;
}

const SIZE_SPEC = {
  sm: {
    iconPx: 28,
    iconClass: "h-7 w-7",
    horizWidth: 98,
    horizHeight: 28,
    horizClass: "h-7 w-auto",
    wordmarkWidth: 88,
    wordmarkHeight: 20,
    wordmarkClass: "h-5 w-auto",
    taglineClass: "text-[10px]",
  },
  md: {
    iconPx: 34,
    iconClass: "h-[34px] w-[34px]",
    horizWidth: 119,
    horizHeight: 34,
    horizClass: "h-[34px] w-auto",
    wordmarkWidth: 105,
    wordmarkHeight: 24,
    wordmarkClass: "h-6 w-auto",
    taglineClass: "text-[11px]",
  },
  lg: {
    iconPx: 44,
    iconClass: "h-11 w-11",
    horizWidth: 147,
    horizHeight: 42,
    horizClass: "h-[42px] w-auto",
    wordmarkWidth: 132,
    wordmarkHeight: 30,
    wordmarkClass: "h-[30px] w-auto",
    taglineClass: "text-xs",
  },
} as const;

/**
 * Official UniTest Brand Component.
 * Renders optimized assets derived directly from the approved `public/unitest-logo.png` source of truth:
 * - Standalone square application icon (`/brand/unitest-icon.png`) for compact/collapsed states.
 * - Compact horizontal logo without tagline (`/brand/unitest-logo-horizontal.png`) for navigation bars.
 * - Icon + official gradient wordmark (`/brand/unitest-wordmark.png`) + high-contrast theme-aware tagline
 *   when `showTagline` is enabled on auth screens and footers.
 */
export function UniTestLogo({
  className,
  size = "md",
  showWordmark = true,
  showTagline = false,
}: UniTestLogoProps) {
  const spec = SIZE_SPEC[size];

  if (!showWordmark) {
    return (
      <span className={cn("inline-flex shrink-0 items-center select-none", className)}>
        <img
          src="/brand/unitest-icon.png"
          alt={APP_CONFIG.name}
          width={spec.iconPx}
          height={spec.iconPx}
          decoding="async"
          className={cn("shrink-0 object-contain", spec.iconClass)}
        />
      </span>
    );
  }

  if (!showTagline) {
    return (
      <span className={cn("inline-flex shrink-0 items-center select-none", className)}>
        <img
          src="/brand/unitest-logo-horizontal.png"
          alt={APP_CONFIG.name}
          width={spec.horizWidth}
          height={spec.horizHeight}
          decoding="async"
          className={cn(
            "shrink-0 object-contain dark:brightness-110",
            spec.horizClass
          )}
        />
      </span>
    );
  }

  return (
    <div className={cn("inline-flex items-center gap-2.5 select-none", className)}>
      <img
        src="/brand/unitest-icon.png"
        alt=""
        aria-hidden="true"
        width={spec.iconPx}
        height={spec.iconPx}
        decoding="async"
        className={cn("shrink-0 object-contain", spec.iconClass)}
      />
      <div className="flex flex-col items-start leading-none">
        <img
          src="/brand/unitest-wordmark.png"
          alt={APP_CONFIG.name}
          width={spec.wordmarkWidth}
          height={spec.wordmarkHeight}
          decoding="async"
          className={cn(
            "shrink-0 object-contain dark:brightness-110",
            spec.wordmarkClass
          )}
        />
        <span
          className={cn(
            "mt-1 font-medium tracking-wide text-slate-600 dark:text-slate-300",
            spec.taglineClass
          )}
        >
          {APP_CONFIG.tagline}
        </span>
      </div>
    </div>
  );
}
