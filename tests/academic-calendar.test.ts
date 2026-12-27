import { it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { calendarEditions, calendarIndex, readCalendarGrid, type CalendarCell } from '../src/providers/academic-calendar.ts'
import { AcademicCalendarService } from '../src/services/academic-calendar.ts'
import { academicTermOn, calendarOn, examWeekOn, teachingDay, type CalendarState } from '../src/shared/academic-calendar.ts'
import { calendarFixture } from './fixtures/calendar.ts'

const base = 'https://www.xjtlu.edu.cn/wp-content/uploads/'
const student = base + '2026/08/ACADEMIC-CALENDAR-2026-27-FOR-STUDENT-XJTLU.pdf'
it('selects only the latest public student edition on the official host for each year', () => {
  const rows = [
    student.replace('www.', 'other.'), student.replace('https:', 'http:'),
    student.replace('STUDENT', 'STAFF'), student.replace('2026-27', '2026-28'),
    student + '?other=1', student.replace('www.', 'www.bad.example@www.'),
    student, student.replace('08/', '02/'), student.replace('2026-27', '202526')
  ].map(source_url => ({source_url}))
  assert.deepEqual([...calendarEditions([null, {}, ...rows])], [
    ['2026/27', student], ['2025/26', rows.at(-1)!.source_url]
  ])
  assert.equal(calendarEditions({}).size, 0)
})

// A different academic year with a leap day, an extra calendar-week column,
// two teaching sequences and a mixed revision/exam week.
function grid() {
  const cells: CalendarCell[] = []
  const label = (text: string, x: number, y: number) => cells.push({text,x,y,width:10,height:8})
  label('Xi’an Jiaotong-Liverpool University 2027-2028 Academic Calendar (STUDENT)', 0, 1200)
  const start = Date.parse('2027-08-30')
  const dow = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']
  dow.forEach((s,i) => label(s, i*20, 1100))
  for (let i=0; i<53; i++) {
    const y = 1080 - i*20
    label(String(i+1), -20, y)
    for (let j=0; j<7; j++) label(String(new Date(start + (i*7+j)*86_400_000).getUTCDate()), j*20, y)
    if (i>=1 && i<=12) label('Week ' + i, 145, y)
    else if (i>=25 && i<=37) label('Week ' + (i-24), 145, y)
    else if (i===16) label('Revision and Examinations', 145, y)
    else if (i===39) label('Examination week', 145, y)
    else if (i===48) label('Resit Exams', 145, y)
  }
  label('National holidays',30,12)
  label('University closure days',130,12)
  const fills = [
    {left:10,right:30,bottom:8,top:20,colour:'#cc0000'},
    {left:110,right:130,bottom:8,top:20,colour:'#3300ee'},
    {left:0,right:18,bottom:1058,top:1070,colour:'#cc0000'},
    {left:20,right:38,bottom:1058,top:1070,colour:'#3300ee'}
  ]
  return {cells,fills}
}

it('derives weeks, closures and semester boundaries from the printed dates and legend', () => {
  const {cells,fills} = grid()
  const parsed = readCalendarGrid(cells,fills,'2027/28','2027-09-10T00:00:00Z')
  assert.deepEqual(parsed.closed, ['2027-09-06','2027-09-07'])
  assert.deepEqual(parsed.terms.map(t => t.weeks.length), [12,13])
  assert.deepEqual(parsed.examWeeks, ['2027-12-20','2028-05-29','2028-07-31'])
  assert.equal(examWeekOn('2027-12-26',[parsed]), true)
  assert.equal(examWeekOn('2027-12-27',[parsed]), false)
  assert.equal(examWeekOn('2028-08-01',[parsed]), true)
  assert.equal(examWeekOn('2028-11-01',[parsed]), null)
  assert.deepEqual(academicTermOn('2028-02-29',[parsed]), {year:'2027/28', semester:2})
  const state = { ...calendarFixture(), years:[parsed] }
  const term = {year:parsed.year,semester:1 as const}
  assert.ok(teachingDay('2027-09-06',term,state).message)
  assert.equal(teachingDay('2027-09-08',term,state).week,1)
  const previous = calendarFixture().years[0]
  previous.terms[1].until = '2027-09-05'
  assert.equal(calendarOn('2027-08-31',[previous,parsed])?.year, '2027/28')
  assert.equal(teachingDay('2027-09-01',{year:previous.year,semester:2},{...state, years:[previous,parsed]}).known, false)
})

it('rejects mismatched, incomplete or ambiguous school documents', () => {
  const {cells,fills} = grid()
  assert.throws(() => readCalendarGrid(cells,fills,'2026/27',''))
  assert.throws(() => readCalendarGrid(cells,[],'2027/28',''))
  assert.throws(() => readCalendarGrid(cells.filter(c => c.text !== 'Week 3'),fills,'2027/28',''))
  assert.throws(() => readCalendarGrid(cells.filter(c => c.text !== 'Mon'),fills,'2027/28',''))
  cells.find(c => c.y===1080 && c.x===20)!.text = '25'
  assert.throws(() => readCalendarGrid(cells,fills,'2027/28',''))
})

it('keeps an August resit week usable when only an adjacent calendar is unavailable', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xjtlu-handover-'))
  t.after(async () => { await rm(join(dir, 'academic-calendars.json'), { force: true }); await rmdir(dir) })
  const now = Date.parse('2027-08-03T01:00:00Z')
  t.mock.method(Date, 'now', () => now)
  const updates: CalendarState[] = []
  const next = student.replace('2026-27', '2027-28')
  let requests = 0
  const service = new AcademicCalendarService(dir, state => updates.push(state), async url => {
    requests++
    if (url === next) throw Error('Next year unavailable')
    return new TextEncoder().encode(url === calendarIndex
      ? JSON.stringify([{ source_url: next }, { source_url: student }]) : '%PDF-student')
  }, async (_bytes, year, fetchedAt) => {
    assert.equal(year, '2026/27')
    return { ...calendarFixture().years[0], fetchedAt }
  })
  await service.refresh('2026/27')
  assert.equal(updates.at(-1)!.issue, null)
  assert.equal(examWeekOn('2027-08-03', updates.at(-1)!.years), true)
  await service.refresh('2027/28')
  assert.ok(updates.at(-1)!.issue)
  const before = requests
  await service.refresh()
  assert.equal(updates.at(-1)!.issue, null)
  assert.equal(requests, before)
})

it('coalesces requests and preserves a verified calendar when the public PDF is unavailable', async t => {
  const dir = await mkdtemp(join(tmpdir(),'xjtlu-calendar-'))
  const file = join(dir,'academic-calendars.json')
  t.after(async () => { await rm(file, {force:true}); await rmdir(dir) })
  const fixture = calendarFixture()
  const original = JSON.stringify({version:1, years:fixture.years})
  await writeFile(file, original)
  const requests: string[] = []
  const updates: CalendarState[] = []
  const service = new AcademicCalendarService(dir, state=>updates.push(state), async url => {
    requests.push(url)
    return new TextEncoder().encode(url === calendarIndex ? JSON.stringify([{source_url: student}]) : '<html>maintenance</html>')
  })
  await service.restore()
  assert.deepEqual(updates.at(-1), fixture)
  await Promise.all([service.refresh('2026/27',true), service.refresh('2026/27',true)])
  await service.refresh('2026/27')
  assert.deepEqual(requests,[calendarIndex,student])
  assert.deepEqual(updates.map(s => s.loading),[false,true,false])
  assert.ok(updates.at(-1)!.issue)
  assert.deepEqual(updates.at(-1)!.years,fixture.years)
  assert.equal(await readFile(file,'utf8'), original)
  await writeFile(file, original.replace('2026-09-07','2026-09-08'))
  const fresh = new AcademicCalendarService(dir, state => updates.push(state), async () => { throw Error('offline') })
  await fresh.restore()
  await fresh.refresh()
  assert.deepEqual(updates.at(-1)!.years,[])
  assert.ok(updates.at(-1)!.issue)
})
