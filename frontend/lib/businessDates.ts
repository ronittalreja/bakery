// Business date helpers for the frontend - all business dates are IST (Asia/Kolkata).
// NEVER use toISOString() for business dates: it returns the UTC date,
// which is one day behind IST between 00:00-05:29 IST, and shifts
// local-midnight picker dates back a day.

const IST = 'Asia/Kolkata';

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit'
});

// 'YYYY-MM-DD' in IST for a Date/timestamp/string input.
// 'YYYY-MM-DD' and naive 'YYYY-MM-DD HH:mm:ss' strings pass through unchanged.
export function istDateString(input?: Date | string | null): string {
  if (input == null) return '';
  const s = input.toString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    return s.slice(0, 10);
  }
  const d = input instanceof Date ? input : new Date(input);
  if (isNaN(d.getTime())) return '';
  return dateFormatter.format(d);
}

// Today's date in IST as 'YYYY-MM-DD'
export function istToday(): string {
  return istDateString(new Date());
}

// Current month in IST as 'YYYY-MM'
export function istMonth(): string {
  return istToday().slice(0, 7);
}

// Add days to a 'YYYY-MM-DD' string - UTC-anchored, timezone-independent
export function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (isNaN(d.getTime())) return dateStr;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// 'YYYY-MM-DD' from a Date object's LOCAL calendar components.
// Use this for date-picker values (react-day-picker etc.) - the picker
// already represents the intended calendar day in local time.
export function localDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ---- Period (month + year) navigation for selector dropdowns ----
// month uses the app's convention: 1-12 = that month, 0 = "all months of year".
// Ordering treats "All" as the year-end summary slot: Dec(Y) -> All(Y) -> Jan(Y+1).
// Base-13 positions keep every period distinct.

export function periodPos(month: number, year: number): number {
  return year * 13 + (month === 0 ? 12 : month - 1);
}

export function shiftPeriod(month: number, year: number, dir: -1 | 1): { month: number; year: number } {
  const pos = periodPos(month, year) + dir;
  const y = Math.floor(pos / 13);
  const slot = pos - y * 13;
  return slot === 12 ? { month: 0, year: y } : { month: slot + 1, year: y };
}

// Can the period move forward? Block anything past the current IST month —
// "All of current year" is the latest allowed period.
export function canShiftPeriodNext(month: number, year: number): boolean {
  const [cy, cm] = istMonth().split('-').map(Number);
  return periodPos(month, year) < periodPos(cm, cy);
}
