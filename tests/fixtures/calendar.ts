import type { CalendarState } from '../../src/shared/academic-calendar.ts'

// Deterministic schedule for offline timetable, attendance and exam tests.
export function calendarFixture(): CalendarState {
  const weeks = (start: string, length: number): string[] => Array.from({length}, (_, i) =>
    new Date(Date.parse(start) + i * 7 * 86_400_000).toISOString().slice(0, 10))
  return {loading: false, issue: null, years: [{
    year: '2026/27', fetchedAt: '2026-11-16T00:00:00.000Z',
    terms: [
      {from: '2026-08-31', until: '2027-02-21', weeks: [...weeks('2026-09-07', 3), ...weeks('2026-10-05', 10)]},
      {from: '2027-02-22', until: '2027-08-29', weeks: weeks('2027-02-22', 13)}
    ],
    closed: ['2026-09-25','2026-10-01','2027-01-01','2027-04-05'],
    examWeeks: ['2026-12-28','2027-01-04','2027-05-31','2027-06-07','2027-08-02']
  }]}
}
