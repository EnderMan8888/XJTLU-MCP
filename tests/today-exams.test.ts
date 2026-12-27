import { it } from 'node:test'
import assert from 'node:assert/strict'
import { initialEbridgeState, type EbridgeExam } from '../src/shared/ebridge.ts'
import { todayExams } from '../src/shared/today-exams.ts'
import { calendarFixture } from './fixtures/calendar.ts'

const midnight = Date.parse('2026-12-27T16:00:00Z')
const state = () => ({...initialEbridgeState(),phase:'connected' as const, calendar:calendarFixture(), examsAt:new Date(midnight).toISOString()})
const sitting = (dateKey: string | null, startTime: string): EbridgeExam => ({
  id:String(dateKey)+startTime, code:'DEMO101', title:'Module', date:dateKey || '', dateKey, day:'',
  admissionTime:'08:30', startTime, duration:'2 hours', room:'DEMO-HALL', seat:'A12', area:'A', entrance:'West'
})

it('switches to exam week at Beijing midnight, showing only today’s sittings in order', () => {
  const s = state()
  s.exams = [sitting('2026-12-28','13:00'),sitting('2026-12-29','08:00'),sitting('2026-12-28',''),
    sitting('2026-12-28','9:00'),sitting('2026-12-28','2:00 PM'),sitting('2026-12-28','12:15 pm')]
  assert.equal(todayExams(s,midnight-1).visible,false)
  const today = todayExams(s,midnight)
  assert.equal(today.visible,true)
  assert.deepEqual(today.rows.map(row => row.startTime),['9:00','12:15 pm','13:00','2:00 PM',''])
  assert.equal(today.rows[0].admissionTime,'08:30')
  assert.equal(today.rows[0].seat,'A12')
  assert.equal(today.rows[0].entrance,'West')
  assert.equal(todayExams(s,Date.parse('2027-01-01')).visible,true)
  assert.equal(todayExams(s,Date.parse('2027-08-04')).visible,true)
  assert.equal(todayExams(s,Date.parse('2027-08-09')).visible,false)
})

it('only confirms an empty day with a complete, current personal timetable', () => {
  const s = state()
  assert.equal(todayExams(s,midnight).confirmedEmpty,true)
  assert.equal(todayExams(s,midnight+86_400_000).confirmedEmpty,false)
  assert.equal(todayExams({...s,examsAt:null},midnight).confirmedEmpty,false)
  assert.equal(todayExams({...s,phase:'expired'},midnight).confirmedEmpty,false)
  assert.equal(todayExams({...s,exams:[sitting(null,'12:30')]},midnight).confirmedEmpty,false)
  s.issues.exams = 'Unavailable'
  assert.equal(todayExams(s,midnight).confirmedEmpty,false)
  s.issues.exams = null
  s.localCache.restored.push('exams')
  assert.equal(todayExams(s,midnight).confirmedEmpty,false)
})

it('keeps a confirmed personal exam visible outside exam weeks and when calendar lookup fails', () => {
  const s = state()
  s.exams = [sitting('2026-12-27','13:00')]
  const exam = todayExams(s,midnight-1)
  assert.equal(exam.examWeek,false)
  assert.equal(exam.visible,true)
  s.calendar.years = []
  assert.equal(todayExams(s,midnight-1).examWeek,null)
  assert.equal(todayExams(s,midnight-1).rows.length,1)
})
