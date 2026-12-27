import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { calendarEditions, calendarIndex, parseStudentCalendar } from '../providers/academic-calendar.ts'
import { beijingDate, calendarOn, mondayOf, type AcademicCalendar, type CalendarState } from '../shared/academic-calendar.ts'

const date = z.iso.date()
const monday = date.refine(value => mondayOf(value) === value)
const semester = z.object({ from: monday, until: date, weeks: z.array(monday).min(8).max(24) })
const record = z.object({
  year: z.string().regex(/^20\d{2}\/\d{2}$/), terms: z.tuple([semester, semester]),
  closed: z.array(date).min(1).max(180), examWeeks: z.array(monday).min(2).max(24), fetchedAt: z.iso.datetime()
}).refine(({ year, terms: [a, b], closed, examWeeks }) => {
  const start = Number(year.slice(0, 4))
  return year.endsWith(String(start + 1).slice(-2)) && a.from.startsWith(String(start)) && b.from.startsWith(String(start + 1)) &&
    b.until.startsWith(String(start + 1)) && Date.parse(a.until) + 86_400_000 === Date.parse(b.from) &&
    [a, b].every(term => term.weeks.every((week, i) => week >= term.from && week <= term.until && (!i || term.weeks[i - 1] < week))) &&
    [...closed, ...examWeeks].every(value => value >= a.from && value <= b.until)
})
const cache = z.object({ version: z.literal(1), years: z.array(record).max(4) })
const day = 86_400_000

async function publicFile(url: string, limit: number): Promise<Uint8Array> {
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(9_000)
  })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw Error('Calendar request failed')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) { await reader.cancel(); throw Error('Calendar too large') }
    chunks.push(value)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

// Public data is independent of the optional encrypted personal timetable
// cache. Persist only validated dates and timestamps, never PDF bytes or URLs.
export class AcademicCalendarService {
  private years: AcademicCalendar[] = []
  private readonly directory: string
  private readonly file: string
  private readonly publish: (state: CalendarState) => void
  private readonly download: typeof publicFile
  private readonly parse: typeof parseStudentCalendar
  private pending: Promise<void> | null = null
  private lastAttempt = 0
  private requestedYear: string | undefined
  private requestOnlyIssue = false

  constructor(directory: string, publish: (state: CalendarState) => void, download = publicFile, parse = parseStudentCalendar) {
    this.directory = directory
    this.file = join(directory, 'academic-calendars.json')
    this.publish = publish
    this.download = download
    this.parse = parse
  }

  async restore(): Promise<void> {
    try {
      if ((await stat(this.file)).size > 64 * 1024) return
      this.years = cache.parse(JSON.parse(await readFile(this.file, 'utf8'))).years
      this.publish({ years: this.years, loading: false, issue: null })
    } catch { /* Missing or invalid cache. The next check will use the public feed. */ }
  }

  private async save(): Promise<void> {
    const temporary = join(this.directory, 'calendar-' + randomUUID() + '.tmp')
    await mkdir(this.directory, { recursive: true })
    try {
      await writeFile(temporary, JSON.stringify(cache.parse({ version: 1, years: this.years })), { flag: 'wx' })
      await rename(temporary, this.file)
    } finally {
      await rm(temporary, { force: true }).catch(() => {})
    }
  }

  refresh(termYear?: string, force = false): Promise<void> {
    const changed = termYear !== this.requestedYear
    this.requestedYear = termYear
    if (this.pending) return this.pending
    const now = Date.now()
    const current = calendarOn(beijingDate(now), this.years)
    const fresh = (entry?: AcademicCalendar): boolean => !!entry && now >= Date.parse(entry.fetchedAt) && now - Date.parse(entry.fetchedAt) < day
    const target = this.years.find(entry => entry.year === termYear)
    if (!force && fresh(current) && (!termYear || fresh(target))) {
      // A timetable for a different year can disappear on disconnect or a
      // switch of account. Its warning no longer applies to this dashboard.
      if (changed && this.requestOnlyIssue) {
        this.requestOnlyIssue = false
        this.publish({ years: this.years, loading: false, issue: null })
      }
      return Promise.resolve()
    }
    if (!force && !changed && now - this.lastAttempt < 30 * 60_000) return Promise.resolve()
    this.lastAttempt = now
    this.pending = this.update(now).finally(() => { this.pending = null })
    return this.pending
  }

  private async update(now: number): Promise<void> {
    const today = beijingDate(now)
    this.publish({ years: this.years, loading: true, issue: null })
    let issue: string | null = null
    let requestIssue: string | null = null
    let updated = false
    let requested = this.requestedYear
    try {
      const index = await this.download(calendarIndex, 256 * 1024)
      const editions = calendarEditions(JSON.parse(new TextDecoder().decode(index)))
      if (!editions.size) throw Error('No public student calendars')
      // Use broad discovery windows around the August/September handover.
      // Only the dates in each verified PDF decide which term is in force.
      const targets = new Set([...editions.keys()].filter(year => {
        const start = Number(year.slice(0, 4))
        return today >= start + '-08-01' && today <= (start + 1) + '-09-15'
      }))
      const checked = new Set<string>()
      const failures = new Map<string, string>()
      for (;;) {
        // A timetable may arrive while the public index is loading.
        requested = this.requestedYear
        if (requested && editions.has(requested)) targets.add(requested)
        const year = [...targets].find(value => !checked.has(value))
        if (!year) break
        checked.add(year)
        let received = false
        try {
          const bytes = await this.download(editions.get(year)!, 3 * 1024 * 1024)
          if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw Error('Expected PDF')
          received = true
          const parsed = record.parse(await this.parse(bytes, year, new Date(now).toISOString()))
          const years = [parsed, ...this.years.filter(c => c.year !== year)]
          const active = calendarOn(today, years)
          const keep = (c: AcademicCalendar): number => Number(c === active || c.year === this.requestedYear)
          this.years = years.sort((a, b) => keep(b) - keep(a)).slice(0, 4)
          updated = true
        } catch {
          failures.set(year, this.years.some(c => c.year === year)
            ? '校历更新失败，正在使用上次从官网读取的校历。'
            : received ? '无法识别官网校历的版式，暂时无法确认教学周。' : '未能从西浦官网读取学生校历。')
        }
      }
      if (updated) {
        try { await this.save() } catch { issue ??= '校历已更新，但未能保存到本机。' }
      }
      // During the handover, an unavailable adjacent PDF has no bearing on
      // the current calendar unless the person's timetable actually needs it.
      const current = calendarOn(today, this.years)
      const unavailable = '官网暂未提供该学年的学生校历。'
      const yearIssue = (year: string): string | null => {
        if (editions.has(year)) return failures.get(year) ?? null
        return this.years.some(c => c.year === year) ? '校历更新失败，正在使用上次从官网读取的校历。' : unavailable
      }
      issue = (current ? yearIssue(current.year) : failures.values().next().value ?? unavailable) ?? issue
      if (this.requestedYear) requestIssue = yearIssue(this.requestedYear)
    } catch {
      issue = calendarOn(today, this.years) ? '校历更新失败，正在使用上次从官网读取的校历。' : '未能从西浦官网读取学生校历。'
    }
    // A new timetable can arrive during the atomic cache write, after the
    // edition loop has finished. Pick up a newly requested year in that case.
    if (updated && requested !== this.requestedYear && this.requestedYear &&
        !this.years.some(c => c.year === this.requestedYear)) return this.update(Date.now())
    this.requestOnlyIssue = !issue && !!requestIssue
    this.publish({ years: this.years, loading: false, issue: issue ?? requestIssue })
  }
}
