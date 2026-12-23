"use client"

import * as React from "react"
import { format } from "date-fns"
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { istToday } from "@/lib/businessDates"

// Parse 'YYYY-MM-DD' as a local date (no UTC shift)
const parseDate = (ds: string) => {
  const [y, m, d] = ds.split("-").map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}
const toDS = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`

interface DatePickerProps {
  value: string // 'YYYY-MM-DD'
  onChange: (date: string) => void
  className?: string
  disabled?: boolean
  placeholder?: string
  allowFuture?: boolean // expiry dates, scheduled events — default is past-only
}

// IST-aware single-date picker. Future dates are disabled — business data
// only exists up to today. Emits 'YYYY-MM-DD' like the old native input.
// ‹ › steppers sit outside the field: [‹][ field ][›].
export function DatePicker({ value, onChange, className, disabled, placeholder = "Pick a date", allowFuture }: DatePickerProps) {
  const [open, setOpen] = React.useState(false)
  const today = React.useMemo(() => parseDate(istToday()), [])
  const selected = value ? parseDate(value) : undefined

  // Steppers shift by one day; when empty they step from today.
  const base = selected ?? today
  const prevDate = new Date(base); prevDate.setDate(prevDate.getDate() - 1)
  const nextDate = new Date(base); nextDate.setDate(nextDate.getDate() + 1)
  const canNext = allowFuture || nextDate <= today

  return (
    <div className={cn("flex items-center", className)}>
      <Button
        type="button"
        variant="outline"
        size="icon"
        disabled={disabled}
        className="h-9 w-9 shrink-0 rounded-r-none border-r-0"
        onClick={() => onChange(toDS(prevDate))}
        aria-label="Previous day"
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            disabled={disabled}
            className={cn("h-9 flex-1 justify-start text-left font-normal bg-white rounded-none", !value && "text-muted-foreground")}
          >
            <CalendarDays className="mr-2 h-4 w-4 text-slate-500" />
            {value ? format(selected ?? today, "dd MMM yyyy") : <span>{placeholder}</span>}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={selected}
            onSelect={(d) => {
              if (!d) return
              onChange(toDS(d))
              setOpen(false)
            }}
            defaultMonth={selected ?? today}
            endMonth={allowFuture ? undefined : today}
            disabled={allowFuture ? undefined : { after: today }}
            className="p-3"
          />
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        variant="outline"
        size="icon"
        disabled={disabled || !canNext}
        className="h-9 w-9 shrink-0 rounded-l-none border-l-0"
        onClick={() => onChange(toDS(nextDate))}
        aria-label="Next day"
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  )
}
