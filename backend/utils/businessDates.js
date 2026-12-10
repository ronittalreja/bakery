// Business date helpers - all dates in this app are IST (Asia/Kolkata).
// NEVER use toISOString() for business dates: it returns the UTC date,
// which is one day behind IST for times between 00:00-05:29 IST.

const IST = 'Asia/Kolkata';

const partsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hour12: false
});

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit'
});

function toDate(input) {
  if (input == null) return null;
  if (input instanceof Date) return isNaN(input) ? null : input;
  const d = new Date(input);
  return isNaN(d) ? null : d;
}

// 'YYYY-MM-DD' in IST. Accepts Date, ISO string, 'YYYY-MM-DD', or 'YYYY-MM-DD HH:mm:ss'.
// 'YYYY-MM-DD' and 'YYYY-MM-DD HH:mm:ss' strings are treated as already-IST wall time.
function istDateString(input) {
  if (input == null) return null;
  const s = input.toString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    // Naive local datetime string - already IST wall time
    return s.slice(0, 10);
  }
  const d = toDate(input);
  if (!d) return null;
  return dateFormatter.format(d);
}

// 'YYYY-MM-DD HH:mm:ss' in IST.
// Date-only input ('YYYY-MM-DD') means midnight IST -> 'YYYY-MM-DD 00:00:00'.
// Naive datetime strings are already IST wall time and pass through unchanged.
function istDateTimeString(input = new Date()) {
  if (typeof input === 'string') {
    const s = input.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s} 00:00:00`;
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
      return s.replace('T', ' ').slice(0, 19);
    }
  }
  const d = toDate(input);
  if (!d) return null;
  const p = {};
  partsFormatter.formatToParts(d).forEach(x => { p[x.type] = x.value; });
  const hh = p.hour === '24' ? '00' : p.hour;
  return `${p.year}-${p.month}-${p.day} ${hh}:${p.minute}:${p.second}`;
}

// Today's date in IST as 'YYYY-MM-DD'
function istToday() {
  return istDateString(new Date());
}

// 'YYYY-MM' month key in IST
function istMonth(input = new Date()) {
  const s = istDateString(input);
  return s ? s.slice(0, 7) : null;
}

// Add days to a 'YYYY-MM-DD' string - UTC-anchored, timezone-independent
function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (isNaN(d)) return dateStr;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

module.exports = { istDateString, istDateTimeString, istToday, istMonth, addDays };
