import type { EbridgeTerm } from './ebridge'

export interface AcademicSemester {
  from: string
  until: string
  // Entry n - 1 is the Monday of teaching week n, as printed by XJTLU.
  weeks: string[]
}

export interface AcademicCalendar {
  year: string
  terms: [AcademicSemester, AcademicSemester]
  closed: string[]
  examWeeks: string[]
  fetchedAt: string
}

export interface CalendarState {
  years: AcademicCalendar[]
  loading: boolean
  issue: string | null
}

export function beijingDate(now = Date.now()): string { return new Date(now + 8 * 3_600_000).toISOString().slice(0, 10) }

export function mondayOf(date: string): string {
  const monday = new Date(date + 'T00:00:00Z')
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7)
  return monday.toISOString().slice(0, 10)
}

// Adjacent editions may both print the week that straddles August/September.
// In an overlap the newer edition determines the active semester.
export function calendarOn(date: string, calendars: AcademicCalendar[]): AcademicCalendar | undefined {
  return calendars.filter(c => c.terms[0].from <= date && date <= c.terms[1].until)
    .sort((a, b) => b.year.localeCompare(a.year))[0]
}

export function academicTermOn(date: string, calendars: AcademicCalendar[]): EbridgeTerm | null {
  const calendar = calendarOn(date, calendars)
  if (!calendar) return null
  return { year: calendar.year, semester: date < calendar.terms[1].from ? 1 : 2 }
}

export function examWeekOn(date: string, calendars: AcademicCalendar[]): boolean | null {
  return calendarOn(date, calendars)?.examWeeks.includes(mondayOf(date)) ?? null
}

export const NON_TEACHING_DAY = '所选日期不在校历教学日内。'

export function teachingDay(date: string, term: EbridgeTerm | null, calendar: CalendarState): { known: boolean; week: number | null; message: string | null } {
  if (!term) return { known: false, week: null, message: '等待确认 eBridge 课表所属学期。' }
  const year = calendar.years.find(entry => entry.year === term.year)
  if (!year) return { known: false, week: null, message: calendar.loading ? '正在从西浦官网读取学生校历…' : '未取得课表所属学年的学生校历，无法确认教学周。' }
  const semester = year.terms[term.semester - 1]
  if (date < semester.from || date > semester.until || calendarOn(date, calendar.years)?.year !== term.year) {
    return { known: false, week: null, message: '当前 eBridge 课表不属于所选日期所在的学期，请刷新教务信息。' }
  }
  const week = semester.weeks.indexOf(mondayOf(date)) + 1
  if (!week || year.closed.includes(date)) return { known: true, week: week || null, message: NON_TEACHING_DAY }
  return { known: true, week, message: null }
}

export function scheduledInWeek(pattern:string,week:number):boolean|null {
  const text=pattern.replace(/^Week:\s*/i,'').replace(/\s/g,'').replace(/[–—]/g,'-')
  if(!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(text))return null
  let found=false
  for(const range of text.split(',')){
    const [start,end=start]=range.split('-').map(Number)
    if(start<1||end<start||end>60)return null
    if(week>=start&&week<=end)found=true
  }
  return found
}
