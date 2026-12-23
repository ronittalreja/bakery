"use client"

import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { istMonth } from "@/lib/businessDates"

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

interface MonthPickerProps {
  value: string // 'YYYY-MM' ('' = all, when nullable)
  onChange: (month: string) => void
  className?: string
  disabled?: boolean
  nullable?: boolean // show an "All" tile that emits ''
  allLabel?: string
  allowFuture?: boolean // planning pages (birthdays, events) may need future months
}

// IST-aware month picker — past months only by default, ‹ › year arrows,
// month grid. Emits 'YYYY-MM' like the old native type="month" input.
// ‹ › steppers sit outside the field: [‹][ field ][›].
export function MonthPicker({ value, onChange, className, disabled, nullable, allLabel = "All", allowFuture }: MonthPickerProps) {
  const [open, setOpen] = React.useState(false)
  const current = React.useMemo(() => istMonth(), []) // 'YYYY-MM' IST
  const [viewYear, setViewYear] = React.useState(() => (value || current).slice(0, 4))

  const isFuture = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, "0")}` > current
  const canGoNext = Number(viewYear) < Number(current.slice(0, 4))

  // Steppers shift one month; when empty they step from the current month.
  const shiftMonth = (delta: number) => {
    const [y, m] = (value || current).split("-").map(Number)
    const d = new Date(y, m - 1 + delta, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
  }
  const nextYm = shiftMonth(1)
  const canStepNext = allowFuture || nextYm <= current

  const label = value
    ? `${MONTHS[Number(value.slice(5, 7)) - 1]} ${value.slice(0, 4)}`
    : nullable
      ? allLabel
      : "Pick month"

  return (
    <div className={cn("flex items-center", className)}>
      <Button
        type="button"
        variant="outline"
        size="icon"
        disabled={disabled}
        className="h-9 w-9 shrink-0 rounded-r-none border-r-0"
        onClick={() => onChange(shiftMonth(-1))}
        aria-label="Previous month"
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o && value) setViewYear(value.slice(0, 4)); }}>
        <PopoverTrigger asChild>
          <Button variant="outline" disabled={disabled} className={cn("h-9 flex-1 justify-start font-normal bg-white rounded-none", !value && "text-muted-foreground")}>
            {label}
          </Button>
        </PopoverTrigger>
      <PopoverContent className="w-[260px] p-3" align="start">
        <div className="flex items-center justify-between mb-2">
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setViewYear((y) => String(Number(y) - 1))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="text-sm font-semibold">{viewYear}</div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={!allowFuture && !canGoNext}
            onClick={() => setViewYear((y) => String(Number(y) + 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        {nullable && (
          <button
            type="button"
            onClick={() => { onChange(""); setOpen(false) }}
            className={cn(
              "mb-2 w-full rounded-md px-2 py-1.5 text-sm transition-colors",
              !value ? "bg-blue-600 text-white font-semibold" : "hover:bg-slate-100 text-slate-700"
            )}
          >
            {allLabel}
          </button>
        )}
        <div className="grid grid-cols-3 gap-1.5">
          {MONTHS.map((m, i) => {
            const ym = `${viewYear}-${String(i + 1).padStart(2, "0")}`
            const future = !allowFuture && isFuture(Number(viewYear), i)
            const active = value === ym
            return (
              <button
                key={m}
                type="button"
                disabled={future}
                onClick={() => { onChange(ym); setOpen(false) }}
                className={cn(
                  "rounded-md px-2 py-1.5 text-sm transition-colors",
                  active
                    ? "bg-blue-600 text-white font-semibold"
                    : future
                      ? "text-slate-300 cursor-not-allowed"
                      : "hover:bg-slate-100 text-slate-700"
                )}
              >
                {m}
              </button>
            )
          })}
        </div>
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        variant="outline"
        size="icon"
        disabled={disabled || !canStepNext}
        className="h-9 w-9 shrink-0 rounded-l-none border-l-0"
        onClick={() => onChange(nextYm)}
        aria-label="Next month"
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  )
}
