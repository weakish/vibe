export interface ParsedTimestamp {
  iso: string;
  hasTimeZone: boolean;
  originalOffset?: string;
}

const TZ_SUFFIX_RE = /(Z|[+-]\d{2}:?\d{2}|\s+UTC)$/i;

export function validateTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function parseTimestampInfo(raw?: string | null): ParsedTimestamp | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const tzMatch = trimmed.match(TZ_SUFFIX_RE);
  const hasTimeZone = Boolean(tzMatch);
  const originalOffset = tzMatch?.[1]?.trim();

  const dateTime = tzMatch ? trimmed.slice(0, tzMatch.index).trimEnd() : trimmed;
  const isoBase = dateTime.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/, '$1T$2');
  const isoOffset = originalOffset?.toUpperCase() === 'UTC' ? 'Z' : originalOffset ?? 'Z';
  const normalized = `${isoBase}${isoOffset}`;
  const parsed = Date.parse(normalized);
  if (Number.isNaN(parsed)) {
    const fallback = Date.parse(trimmed);
    if (Number.isNaN(fallback)) return null;
    return {
      iso: new Date(fallback).toISOString(),
      hasTimeZone: false,
    };
  }

  return {
    iso: new Date(parsed).toISOString(),
    hasTimeZone,
    originalOffset,
  };
}

export function formatDayInTimeZone(isoTimestamp: string, timeZone: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ISO timestamp: ${isoTimestamp}`);
  }
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) {
    throw new Error(`Failed to format day for ${isoTimestamp} in ${timeZone}`);
  }
  return `${year.padStart(4, '0')}-${month}-${day}`;
}

export function formatMonthFromDay(day: string): string {
  return day.slice(0, 7);
}

export function isCalendarDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000')) return false;
  const date = new Date(`${day}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day);
}

export function daysBetween(dayA: string, dayB: string): number {
  if (!isCalendarDay(dayA) || !isCalendarDay(dayB)) {
    throw new Error(`Invalid YYYY-MM-DD day: ${dayA} or ${dayB}`);
  }
  return Math.abs(Date.parse(dayA) - Date.parse(dayB)) / 86_400_000;
}

export function maxDaySpread(days: string[]): number {
  if (days.length <= 1) return 0;
  const sorted = [...days].sort();
  return daysBetween(sorted[0]!, sorted[sorted.length - 1]!);
}
