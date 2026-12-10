export const MANILA_TIMEZONE = "Asia/Manila";
export const MANILA_OFFSET = "+08:00";

/**
 * Formats a Date as 12-hour time in Asia/Manila (e.g. "7:42 AM").
 */
export function formatManilaTimeOnly(date: Date): string {
  return date.toLocaleTimeString("en-US", {
    timeZone: MANILA_TIMEZONE,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/**
 * Formats a Date as short month, day, and 12-hour time in Asia/Manila (e.g. "Nov 17, 7:42 AM").
 */
export function formatManilaDateTime(date: Date | null): string {
  if (!date) return "--";
  return date.toLocaleDateString("en-US", {
    timeZone: MANILA_TIMEZONE,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/**
 * Formats a Date as short month, day, and year in Asia/Manila (e.g. "Nov 17, 2026").
 */
export function formatManilaDateLabel(date: Date): string {
  return date.toLocaleDateString("en-US", {
    timeZone: MANILA_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * Returns the YYYY-MM-DD calendar date string in Asia/Manila.
 */
export function getManilaDateKey(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: MANILA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Returns the UTC Date representing 00:00:00.000 Asia/Manila (+08:00) for the given instant's Manila day.
 */
export function getManilaStartOfToday(now: Date = new Date()): Date {
  return new Date(`${getManilaDateKey(now)}T00:00:00.000${MANILA_OFFSET}`);
}

/**
 * Returns the UTC start and end Date bounds for a YYYY-MM-DD calendar day in Asia/Manila (+08:00).
 */
export function getManilaDayRange(dateStr: string): {
  startOfDay: Date;
  endOfDay: Date;
} {
  return {
    startOfDay: new Date(`${dateStr}T00:00:00.000${MANILA_OFFSET}`),
    endOfDay: new Date(`${dateStr}T23:59:59.999${MANILA_OFFSET}`),
  };
}
