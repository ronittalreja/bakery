/**
 * Utility functions for consistent date formatting across the application
 * All business dates are IST (Asia/Kolkata).
 */

import { istDateString } from "./businessDates";

const IST = 'Asia/Kolkata';

// The API returns DATETIME columns (e.g. sale_date) as naive
// 'YYYY-MM-DD HH:mm:ss' strings holding IST wall-clock time. Parse those
// explicitly as IST; strings with a real zone suffix (Z / ±hh:mm) are
// genuine instants and parse normally.
const NAIVE_DATETIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

const parseDateTime = (date: Date | string | number): Date => {
  if (typeof date === 'string') {
    const m = date.trim().match(NAIVE_DATETIME);
    if (m) {
      return new Date(`${m[1]}T${m[2]}+05:30`);
    }
  }
  return new Date(date);
};

const dayMonthYear = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST, day: '2-digit', month: '2-digit', year: 'numeric'
});

const time24 = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: false
});

const timeOnly = new Intl.DateTimeFormat('en-US', {
  timeZone: IST, hour: 'numeric', minute: '2-digit', hour12: true
});

/**
 * Format a date to DD/MM/YYYY format (IST)
 * @param date - Date object, date string, or timestamp
 * @returns Formatted date string in DD/MM/YYYY format
 */
export const formatDate = (date: Date | string | number): string => {
  try {
    // 'YYYY-MM-DD' strings are already business dates - format directly
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const [y, m, d] = date.split('-');
      return `${d}/${m}/${y}`;
    }
    const dateObj = parseDateTime(date);
    if (isNaN(dateObj.getTime())) {
      return '-';
    }
    // en-GB gives DD/MM/YYYY
    return dayMonthYear.format(dateObj);
  } catch (error) {
    return '-';
  }
};

/**
 * Format a date to DD/MM/YYYY HH:MM format for timestamps (IST)
 * @param date - Date object, date string, or timestamp
 * @returns Formatted date string in DD/MM/YYYY HH:MM format
 */
export const formatDateTime = (date: Date | string | number): string => {
  try {
    const dateObj = parseDateTime(date);
    if (isNaN(dateObj.getTime())) {
      return '-';
    }
    // DD/MM/YYYY HH:MM in IST
    const t = time24.format(dateObj).replace('24:', '00:');
    return `${dayMonthYear.format(dateObj)} ${t}`;
  } catch (error) {
    return '-';
  }
};

/**
 * Format a date to DD/MM/YYYY format for display in cards and headers (IST)
 * @param date - Date object, date string, or timestamp
 * @returns Formatted date string in DD/MM/YYYY format
 */
export const formatDisplayDate = (date: Date | string | number): string => {
  try {
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const [y, m, d] = date.split('-');
      return `${d}/${m}/${y}`;
    }
    const dateObj = parseDateTime(date);
    if (isNaN(dateObj.getTime())) {
      return 'Invalid Date';
    }
    return dayMonthYear.format(dateObj);
  } catch (error) {
    return 'Invalid Date';
  }
};

/**
 * Format time to 12-hour format (HH:MM AM/PM) in IST
 * @param date - Date object, date string, or timestamp
 * @returns Formatted time string in 12-hour format
 */
export const formatTime = (date: Date | string | number): string => {
  try {
    const dateObj = parseDateTime(date);
    if (isNaN(dateObj.getTime())) {
      return '-';
    }
    return timeOnly.format(dateObj);
  } catch (error) {
    return '-';
  }
};

// Re-export for convenience
export { istDateString };
