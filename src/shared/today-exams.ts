import { beijingDate, examWeekOn } from './academic-calendar.ts'
import { compareExams, type EbridgeExam, type EbridgeState } from './ebridge.ts'

export interface TodayExams {
  visible: boolean
  examWeek: boolean | null
  rows: EbridgeExam[]
  incomplete: boolean
  cached: boolean
  confirmedEmpty: boolean
}

// A calendar marks a whole exam week, but only the individual eBridge
// timetable can confirm a sitting. Always surface an out-of-week sitting.
export function todayExams(state: EbridgeState, now = Date.now()): TodayExams {
  const date = beijingDate(now)
  const examWeek = examWeekOn(date, state.calendar.years)
  const rows = state.exams.filter(exam => exam.dateKey === date).sort(compareExams)
  const incomplete = state.exams.some(exam => !exam.dateKey)
  const fetched = Date.parse(state.examsAt ?? '')
  const cached = !!state.examsAt && (state.localCache.restored.includes('exams') ||
    !!state.issues.exams || state.phase !== 'connected' || !Number.isFinite(fetched) || beijingDate(fetched) !== date)
  const confirmedEmpty = !!state.examsAt && !cached && !incomplete && !rows.length
  return { visible: !!examWeek || !!rows.length, examWeek, rows, incomplete, cached, confirmedEmpty }
}
