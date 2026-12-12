"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Calendar } from "@/components/ui/calendar";
import { CalendarDays, X } from "lucide-react";
import { format } from "date-fns";
import { DateRange } from "react-day-picker";

interface DateRangePickerProps {
  dateRange: DateRange | undefined;
  onApply: (range: DateRange | undefined) => void;
}

const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const endOfDay = (d: Date) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; };
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return startOfDay(d); };

function buildPresets(): { label: string; range: DateRange }[] {
  const today = startOfDay(new Date());
  const yesterday = daysAgo(1);
  const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const lastMonthEnd = new Date(today.getFullYear(), today.getMonth(), 0);
  return [
    { label: "Today", range: { from: today, to: today } },
    { label: "Yesterday", range: { from: yesterday, to: yesterday } },
    { label: "Last 7 Days", range: { from: daysAgo(6), to: today } },
    { label: "Last 30 Days", range: { from: daysAgo(29), to: today } },
    { label: "This Month", range: { from: new Date(today.getFullYear(), today.getMonth(), 1), to: today } },
    { label: "Last Month", range: { from: lastMonth, to: endOfDay(lastMonthEnd) } },
  ];
}

export function DateRangePicker({ dateRange, onApply }: DateRangePickerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange | undefined>(dateRange);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const presets = buildPresets();

  useEffect(() => {
    if (open) setDraft(dateRange);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const isSameRange = (a?: DateRange, b?: DateRange) =>
    !!a?.from && !!a?.to && !!b?.from && !!b?.to &&
    startOfDay(a.from).getTime() === startOfDay(b.from).getTime() &&
    startOfDay(a.to).getTime() === startOfDay(b.to).getTime();

  const handlePreset = (label: string, range: DateRange) => {
    setDraft(range);
    setActivePreset(label);
  };

  const handleCalendarSelect = (range: DateRange | undefined) => {
    setDraft(range);
    setActivePreset(presets.find(p => isSameRange(p.range, range))?.label ?? null);
  };

  const handleApply = () => {
    onApply(draft && draft.from ? { from: draft.from, to: draft.to ?? draft.from } : undefined);
    setOpen(false);
  };

  const handleClear = () => {
    setDraft(undefined);
    setActivePreset(null);
    onApply(undefined);
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        variant="outline"
        size="sm"
        className="h-9 bg-white border-slate-300 hover:bg-slate-50"
        onClick={() => setOpen(true)}
      >
        <CalendarDays className="h-4 w-4 mr-2 text-slate-500" />
        {dateRange?.from && dateRange?.to ? (
          <span className="font-medium text-slate-700">
            {format(dateRange.from, "MMM d, yyyy")} – {format(dateRange.to, "MMM d, yyyy")}
          </span>
        ) : (
          <span className="text-slate-500">Select range</span>
        )}
      </Button>

      <DialogContent className="sm:max-w-[560px] p-0 overflow-hidden">
        <DialogHeader className="px-5 pt-5 pb-3 border-b border-slate-100">
          <DialogTitle className="text-base font-semibold text-slate-900">Select Date Range</DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr]">
          {/* Presets */}
          <div className="border-b sm:border-b-0 sm:border-r border-slate-100 p-3 flex sm:flex-col gap-1.5 overflow-x-auto sm:overflow-visible">
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => handlePreset(p.label, p.range)}
                className={`whitespace-nowrap sm:w-full text-left text-sm px-3 py-2 rounded-md transition-colors ${
                  activePreset === p.label
                    ? "bg-blue-50 text-blue-700 font-semibold border border-blue-200"
                    : "text-slate-600 hover:bg-slate-50 border border-transparent"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Calendar */}
          <div className="p-3">
            <Calendar
              mode="range"
              selected={draft}
              onSelect={handleCalendarSelect}
              numberOfMonths={1}
              endMonth={new Date()}
              disabled={{ after: new Date() }}
              className="w-full"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-5 py-4 border-t border-slate-100 bg-slate-50/60">
          <div className="text-sm text-slate-600">
            {draft?.from ? (
              <>
                <span className="font-semibold text-slate-800">{format(draft.from, "MMM d, yyyy")}</span>
                <span className="mx-1.5 text-slate-400">→</span>
                <span className="font-semibold text-slate-800">{format(draft.to ?? draft.from, "MMM d, yyyy")}</span>
                {draft.from && draft.to && (
                  <span className="ml-2 text-xs text-slate-400">
                    ({Math.floor((startOfDay(draft.to).getTime() - startOfDay(draft.from).getTime()) / 86400000) + 1} days)
                  </span>
                )}
              </>
            ) : (
              "No dates selected"
            )}
          </div>
          <div className="flex items-center gap-2">
            {(dateRange || draft) && (
              <Button variant="ghost" size="sm" onClick={handleClear} className="text-slate-500">
                <X className="h-3.5 w-3.5 mr-1" /> Clear
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>Cancel</Button>
            <Button size="sm" onClick={handleApply} disabled={!draft?.from}>
              Apply Range
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
