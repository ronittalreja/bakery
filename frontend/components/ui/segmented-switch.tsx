"use client";

import type { LucideIcon } from "lucide-react";

export interface SegmentedSwitchOption {
  value: string;
  label: string;
  icon?: LucideIcon;
}

interface SegmentedSwitchProps {
  options: SegmentedSwitchOption[];
  value: string;
  onChange: (value: string) => void;
  /** Tailwind text color for the active pill, e.g. "text-pink-700" */
  accentClassName?: string;
  size?: "sm" | "md";
  className?: string;
}

/**
 * Bold, highly-visible segmented switcher — the style used on the
 * Extra Products page (RECORD SALE | MANAGE PRODUCTS).
 */
export function SegmentedSwitch({
  options,
  value,
  onChange,
  accentClassName = "text-slate-900",
  size = "md",
  className = "",
}: SegmentedSwitchProps) {
  return (
    <div
      className={`grid gap-1 p-1.5 bg-slate-200/80 rounded-2xl shadow-inner ${
        size === "sm" ? "text-sm" : ""
      } ${className}`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      role="tablist"
    >
      {options.map((opt) => {
        const Icon = opt.icon;
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={`flex items-center justify-center gap-2 rounded-xl font-bold tracking-wide transition-all ${
              size === "sm" ? "py-2 px-3 text-xs sm:text-sm" : "py-3.5 sm:py-4 text-sm sm:text-base"
            } ${
              active
                ? `bg-white shadow-md scale-[1.02] ${accentClassName}`
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            {Icon && <Icon className={size === "sm" ? "h-4 w-4" : "h-5 w-5"} />}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
