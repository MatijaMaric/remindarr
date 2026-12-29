/**
 * Returns an ISO 8601 week key in the format "GGGG-WNN" for a "YYYY-MM-DD" date
 * key. Works on the calendar date alone, so the local timezone cannot shift it.
 *
 * ISO 8601 weeks: Monday is the first day of the week; week 01 is the week
 * containing the year's first Thursday (equivalently, the week containing
 * January 4th).
 */
export function getISOWeekKeyFromDateKey(dateKey: string): string {
  const [year, month, dayOfMonth] = dateKey.split("-").map(Number);
  const d = new Date(Date.UTC(year, month - 1, dayOfMonth));
  // Convert Sunday (0) to 7 so Monday=1 … Sunday=7
  const day = d.getUTCDay() || 7;
  // Shift to nearest Thursday (ISO week reference day)
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(
    ((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
  );
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
