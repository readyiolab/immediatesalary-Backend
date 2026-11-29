/**
 * India civil dates (Asia/Kolkata, UTC+05:30, no DST).
 * YYYY-MM-DD is that calendar date. Instants are converted to the India date,
 * so 30 Oct 00:00 IST (2026-10-29T18:30:00.000Z) stays 2026-10-30.
 */

const IST_OFFSET_MS = 330 * 60 * 1000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const NAIVE_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

function formatShifted(date) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** @returns {string|null} YYYY-MM-DD in India, or null when the value is not a date. */
function indiaCivilDate(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return formatShifted(value);
  }
  const s = String(value).trim();
  if (DATE_ONLY.test(s)) return s;
  if (NAIVE_DATETIME.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return formatShifted(d);
}

function indiaTodayISO(now = new Date()) {
  return indiaCivilDate(now instanceof Date ? now : new Date(now));
}

/** Whole civil days from `from` to `to` (30 Oct − 7 Oct = 23). Null if either date is invalid. */
function calendarDaysBetween(from, to) {
  const a = indiaCivilDate(from);
  const b = indiaCivilDate(to);
  if (!a || !b) return null;
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

function addCalendarDays(isoDate, days) {
  const base = indiaCivilDate(isoDate);
  if (!base) return null;
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(days || 0)));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** Day of week for an India civil date: 0 = Sunday … 6 = Saturday. Null if invalid. */
function weekdayIndia(isoDate) {
  const base = indiaCivilDate(isoDate);
  if (!base) return null;
  const [y, m, d] = base.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Customer repayment dates must never fall on Sunday — shift to next Monday.
 * Saturdays and other weekdays are unchanged.
 */
function ensureNotSunday(isoDate) {
  const base = indiaCivilDate(isoDate);
  if (!base) return null;
  if (weekdayIndia(base) === 0) return addCalendarDays(base, 1);
  return base;
}

module.exports = {
  indiaCivilDate,
  indiaTodayISO,
  calendarDaysBetween,
  addCalendarDays,
  weekdayIndia,
  ensureNotSunday,
};
