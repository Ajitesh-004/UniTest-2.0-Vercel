"use client";

import React, { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import type {
  BloomLevel,
  DifficultyLevel,
  MasteryStatus,
  RecommendedAction,
} from "@/lib/schemas";

/**
 * Reusable accessible UI primitives following the UniTest Academic SaaS design system.
 * Uses flexible min-heights so labels never overflow or clip at any screen width or zoom level,
 * and provides a controlled NumericInput that allows natural typing, clearing, and blur clamping.
 */

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "teal" | "outline" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { className, variant = "primary", size = "md", disabled, children, ...props },
    ref
  ) => {
    const variants: Record<NonNullable<ButtonProps["variant"]>, string> = {
      primary:
        "bg-indigo-600 text-white hover:bg-indigo-700 dark:bg-indigo-600 dark:hover:bg-indigo-500 shadow-sm",
      teal:
        "bg-teal-600 text-white hover:bg-teal-700 dark:bg-teal-600 dark:hover:bg-teal-500 shadow-sm",
      secondary:
        "bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700",
      outline:
        "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800/80",
      ghost:
        "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-white",
      danger:
        "bg-rose-600 text-white hover:bg-rose-700 dark:bg-rose-600 dark:hover:bg-rose-500 shadow-sm",
    };

    const sizes: Record<NonNullable<ButtonProps["size"]>, string> = {
      sm: "min-h-11 px-3.5 py-1.5 text-xs font-medium rounded-lg gap-1.5 sm:min-h-[34px]",
      md: "min-h-11 px-4 py-2 text-sm font-medium rounded-lg gap-2 sm:min-h-[40px]",
      lg: "min-h-[44px] px-5 py-2.5 text-sm font-semibold rounded-lg gap-2.5",
    };

    return (
      <button
        ref={ref}
        disabled={disabled}
        className={cn(
          "inline-flex max-w-full shrink-0 items-center justify-center text-center leading-snug whitespace-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:opacity-50 disabled:pointer-events-none sm:whitespace-nowrap dark:focus-visible:ring-offset-navy-950 [&_svg]:shrink-0",
          variants[variant],
          sizes[size],
          className
        )}
        {...props}
      >
        {children}
      </button>
    );
  }
);
Button.displayName = "Button";

/**
 * Controlled numeric input that supports temporary empty editing, Backspace/Delete,
 * selection overwrite, and paste—committing clamped values cleanly on blur.
 */
export interface NumericInputProps
  extends Omit<
    React.InputHTMLAttributes<HTMLInputElement>,
    "value" | "onChange" | "type"
  > {
  value: number;
  min: number;
  max: number;
  allowDecimals?: boolean;
  onValueChange: (next: number) => void;
}

export function NumericInput({
  value,
  min,
  max,
  allowDecimals = false,
  onValueChange,
  className,
  onBlur,
  onFocus,
  ...rest
}: NumericInputProps) {
  const [draft, setDraft] = useState<string>(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  const parseValue = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = allowDecimals ? Number.parseFloat(trimmed) : Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const clampValue = (num: number): number => {
    const bounded = Math.max(min, Math.min(max, num));
    return allowDecimals ? Number(bounded.toFixed(2)) : Math.round(bounded);
  };

  return (
    <input
      {...rest}
      type="text"
      inputMode={allowDecimals ? "decimal" : "numeric"}
      value={draft}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onChange={(e) => {
        const raw = e.target.value;
        const pattern = allowDecimals ? /^\d*\.?\d*$/ : /^\d*$/;
        if (!pattern.test(raw)) return;
        setDraft(raw);

        const parsed = parseValue(raw);
        if (parsed !== null && parsed >= min && parsed <= max) {
          onValueChange(allowDecimals ? Number(parsed.toFixed(2)) : parsed);
        }
      }}
      onBlur={(e) => {
        setFocused(false);
        const parsed = parseValue(draft);
        const finalVal = parsed === null ? clampValue(value) : clampValue(parsed);
        setDraft(String(finalVal));
        if (finalVal !== value) {
          onValueChange(finalVal);
        }
        onBlur?.(e);
      }}
      className={cn(
        "rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white",
        className
      )}
    />
  );
}

export function Card({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-xl border border-slate-200/90 bg-white text-slate-900 shadow-sm dark:border-slate-800 dark:bg-slate-900/90 dark:text-slate-100 print-surface",
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "animate-pulse rounded-lg bg-slate-200/80 dark:bg-slate-800/80",
        className
      )}
      aria-hidden="true"
    />
  );
}

export function MasteryBadge({
  status,
  score,
  className,
}: {
  status: MasteryStatus;
  score?: number | null;
  className?: string;
}) {
  const styles: Record<MasteryStatus, { label: string; classes: string }> = {
    mastered: {
      label: "Mastered",
      classes:
        "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70",
    },
    proficient: {
      label: "Proficient",
      classes:
        "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/70",
    },
    developing: {
      label: "Developing",
      classes:
        "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70",
    },
    critical: {
      label: "Needs Revision",
      classes:
        "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70",
    },
    unassessed: {
      label: "Not Yet Practiced",
      classes:
        "bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800/80 dark:text-slate-400 dark:border-slate-700",
    },
  };

  const info = styles[status];

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
        info.classes,
        className
      )}
    >
      <span>{info.label}</span>
      {score !== null && score !== undefined && status !== "unassessed" && (
        <span className="font-mono font-semibold">{score}%</span>
      )}
    </span>
  );
}

export function BloomBadge({
  level,
  className,
}: {
  level: BloomLevel;
  className?: string;
}) {
  const labels: Record<BloomLevel, string> = {
    remember: "Remember",
    understand: "Understand",
    apply: "Apply",
    analyze: "Analyze",
    evaluate: "Evaluate",
    create: "Create",
  };

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-md border border-indigo-200/80 bg-indigo-50/80 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:border-indigo-800/70 dark:bg-indigo-950/50 dark:text-indigo-300",
        className
      )}
    >
      Bloom: {labels[level]}
    </span>
  );
}

export function DifficultyBadge({
  difficulty,
  className,
}: {
  difficulty: DifficultyLevel;
  className?: string;
}) {
  const map: Record<DifficultyLevel, string> = {
    easy: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300",
    medium:
      "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300",
    hard: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-300",
  };

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize",
        map[difficulty],
        className
      )}
    >
      {difficulty}
    </span>
  );
}

export function ActionDecisionBadge({
  action,
  className,
}: {
  action: RecommendedAction;
  className?: string;
}) {
  const map: Record<RecommendedAction, { label: string; style: string }> = {
    revise: {
      label: "Recommended: Review Core Concepts",
      style:
        "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300",
    },
    practice: {
      label: "Recommended: Targeted Practice",
      style:
        "border-teal-200 bg-teal-50 text-teal-700 dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-300",
    },
    advance: {
      label: "Recommended: Ready for Next Level",
      style:
        "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
    },
  };

  const item = map[action];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-md border px-2.5 py-1 text-xs font-semibold",
        item.style,
        className
      )}
    >
      {item.label}
    </span>
  );
}
