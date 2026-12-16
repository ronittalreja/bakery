"use client"

import { localDateStr } from "@/lib/businessDates"

interface DateSelectorProps {
  selectedDate: string
  onDateChange: (date: string) => void
  disabled?: boolean
}

const prettyDate = (ds: string) => {
  const d = new Date(`${ds}T00:00:00`)
  if (isNaN(d.getTime())) return ds
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
}

// Static date display — the date is fixed by the business day, not user-editable
export function DateSelector({ selectedDate }: DateSelectorProps) {
  return (
    <div className="flex items-center gap-2 rounded-full bg-white/90 border border-pink-200 px-3.5 py-1.5 text-sm font-semibold text-slate-700 shadow-sm shadow-pink-100/60">
      <span className="w-1.5 h-1.5 rounded-full bg-pink-400 flex-shrink-0" />
      <span className="whitespace-nowrap">{selectedDate ? prettyDate(selectedDate) : localDateStr(new Date())}</span>
    </div>
  )
}
