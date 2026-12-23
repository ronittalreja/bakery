"use client"

import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

interface PeriodNavProps {
  onPrev: () => void
  onNext: () => void
  canPrev?: boolean
  canNext?: boolean
  className?: string
  children: React.ReactNode
}

// [‹][ selector fields ][›] — attached stepper around month/year controls.
// Future periods are disabled by callers via canNext.
export function PeriodNav({ onPrev, onNext, canPrev = true, canNext = true, className, children }: PeriodNavProps) {
  return (
    <div className={cn("flex items-center", className)}>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="h-9 w-9 shrink-0 rounded-r-none border-r-0"
        disabled={!canPrev}
        onClick={onPrev}
        aria-label="Previous period"
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <div className="flex flex-1 items-center gap-2">{children}</div>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="h-9 w-9 shrink-0 rounded-l-none border-l-0"
        disabled={!canNext}
        onClick={onNext}
        aria-label="Next period"
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  )
}
