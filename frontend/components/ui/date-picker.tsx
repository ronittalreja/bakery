"use client"

import * as React from "react"
import { format } from "date-fns"
import { CalendarDays } from "lucide-react"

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
export function DatePicker({ value, onChange, className, disabled, placeholder = "Pick a date", allowFuture }: DatePickerProps) {
  const [open, setOpen] = React.useState(false)
  const today = React.useMemo(() => parseDate(istToday()), [])
  const selected = value ? parseDate(value) : undefined

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          disabled={disabled}
          className={cn("h-9 justify-start text-left font-normal bg-white", !value && "text-muted-foreground", className)}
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
            const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
            onChange(ds)
            setOpen(false)
          }}
          defaultMonth={selected ?? today}
          endMonth={allowFuture ? undefined : today}
          disabled={allowFuture ? undefined : { after: today }}
          className="p-3"
        />
      </PopoverContent>
    </Popover>
  )
}
