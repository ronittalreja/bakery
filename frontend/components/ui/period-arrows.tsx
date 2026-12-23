"use client"

import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

interface PeriodArrowsProps {
  onPrev: () => void
  onNext: () => void
  canPrev?: boolean
  canNext?: boolean
  className?: string
}

// ‹ › stepper for month/year selector groups — quick period navigation
// without opening dropdowns. Future periods are disabled by callers.
export function PeriodArrows({ onPrev, onNext, canPrev = true, canNext = true, className }: PeriodArrowsProps) {
  return (
    <div className={cn("flex items-center", className)}>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="h-9 w-9 rounded-r-none border-r-0"
        disabled={!canPrev}
        onClick={onPrev}
        aria-label="Previous period"
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="h-9 w-9 rounded-l-none"
        disabled={!canNext}
        onClick={onNext}
        aria-label="Next period"
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  )
}
