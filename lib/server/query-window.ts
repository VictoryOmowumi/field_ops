export function resolveRollingWindowDates(days: number) {
  const end = new Date();
  end.setUTCHours(23, 59, 59, 999);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - Math.max(0, days - 1));
  start.setUTCHours(0, 0, 0, 0);
  return {
    dateFrom: start.toISOString().slice(0, 10),
    dateTo: end.toISOString().slice(0, 10),
  };
}

// A one-sided date filter (dateFrom with no dateTo, or vice versa) must never
// translate into an open-ended query against an unbounded table — that's what
// took Postgres down on 2026-06-30 (reports/overview + reports/rep-performance
// both ran unbounded `gte` scans with no `lte`). Cap whichever side is missing
// instead of leaving it null.
const MAX_OPEN_ENDED_RANGE_DAYS = 31;

/**
 * A finished campaign's own lifetime, not "the last N days from today" — the rolling-window
 * fallback in resolveDateWindow anchors to the current date, which is almost always empty for a
 * campaign that ended weeks or months ago. Pass the result into resolveDateWindow in place of
 * the raw query params when the caller didn't supply an explicit range.
 */
export function resolveCampaignDefaultWindow(campaign: {
  start_date?: string | null;
  end_date?: string | null;
  created_at?: string | null;
}) {
  const dateFrom = campaign.start_date ?? (campaign.created_at ? campaign.created_at.slice(0, 10) : null);
  const dateTo = campaign.end_date ?? new Date().toISOString().slice(0, 10);
  return { dateFrom, dateTo };
}

export function resolveDateWindow(
  dateFrom?: string | null,
  dateTo?: string | null,
  fallbackDays?: number
) {
  if (dateFrom && dateTo) {
    return { dateFrom, dateTo, isDefaultWindow: false };
  }
  if (dateFrom && !dateTo) {
    const from = new Date(`${dateFrom}T00:00:00.000Z`);
    const cappedTo = new Date(from);
    cappedTo.setUTCDate(cappedTo.getUTCDate() + MAX_OPEN_ENDED_RANGE_DAYS);
    const today = new Date();
    today.setUTCHours(23, 59, 59, 999);
    const to = cappedTo.getTime() < today.getTime() ? cappedTo : today;
    return { dateFrom, dateTo: to.toISOString().slice(0, 10), isDefaultWindow: false };
  }
  if (!dateFrom && dateTo) {
    const to = new Date(`${dateTo}T23:59:59.999Z`);
    const cappedFrom = new Date(to);
    cappedFrom.setUTCDate(cappedFrom.getUTCDate() - MAX_OPEN_ENDED_RANGE_DAYS);
    return { dateFrom: cappedFrom.toISOString().slice(0, 10), dateTo, isDefaultWindow: false };
  }
  if (!fallbackDays || fallbackDays <= 0) {
    return { dateFrom: null, dateTo: null, isDefaultWindow: false };
  }
  const rolling = resolveRollingWindowDates(fallbackDays);
  return {
    dateFrom: rolling.dateFrom,
    dateTo: rolling.dateTo,
    isDefaultWindow: true,
  };
}

export const DEFAULT_ORGANIZATION_TIME_ZONE = "Africa/Lagos";
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Milliseconds the given IANA time zone is ahead of UTC at `at` (negative when behind). */
function timeZoneOffsetMs(timeZone: string, at: number) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(at));
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const wallClockAsUtc = Date.UTC(value("year"), value("month") - 1, value("day"), value("hour"), value("minute"), value("second"));
  return wallClockAsUtc - Math.floor(at / 1000) * 1000;
}

/** The UTC instant at which `isoDate` (YYYY-MM-DD) begins in `timeZone`. */
function startOfDayInTimeZone(year: number, month: number, day: number, timeZone: string) {
  const midnightAsUtc = Date.UTC(year, month - 1, day);
  // Two passes so a DST change near midnight resolves to the correct offset.
  let instant = midnightAsUtc - timeZoneOffsetMs(timeZone, midnightAsUtc);
  instant = midnightAsUtc - timeZoneOffsetMs(timeZone, instant);
  return instant;
}

/**
 * Converts calendar dates chosen by a user into created_at bounds for that organisation's day,
 * so "25 June" means 25 June in Lagos, not in UTC. Without a time zone (or with an invalid one)
 * this returns the previous UTC-day bounds unchanged.
 */
export function zonedDayBounds(
  dateFrom?: string | null,
  dateTo?: string | null,
  timeZone?: string | null
): { fromIso: string | null; toIso: string | null } {
  const utcBounds = {
    fromIso: dateFrom ? `${dateFrom}T00:00:00.000Z` : null,
    toIso: dateTo ? `${dateTo}T23:59:59.999Z` : null,
  };
  if (!timeZone) return utcBounds;

  try {
    let fromIso = utcBounds.fromIso;
    let toIso = utcBounds.toIso;
    const fromMatch = dateFrom ? ISO_DATE_RE.exec(dateFrom) : null;
    if (fromMatch) {
      fromIso = new Date(startOfDayInTimeZone(Number(fromMatch[1]), Number(fromMatch[2]), Number(fromMatch[3]), timeZone)).toISOString();
    }
    const toMatch = dateTo ? ISO_DATE_RE.exec(dateTo) : null;
    if (toMatch) {
      const nextDayStart = startOfDayInTimeZone(Number(toMatch[1]), Number(toMatch[2]), Number(toMatch[3]) + 1, timeZone);
      toIso = new Date(nextDayStart - 1).toISOString();
    }
    return { fromIso, toIso };
  } catch {
    // Unknown time zone name: keep the old UTC behaviour rather than failing the request.
    return utcBounds;
  }
}
