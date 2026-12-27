import { randomUUID } from 'node:crypto'
import { integrationVersions } from '../shared/mcp.ts'
import { canRetrySchoolLogin, type AmsState, type ConnectionPhase } from '../shared/ams.ts'
import { compareExams, type EbridgeState } from '../shared/ebridge.ts'
import type { AgentBooking, LibraryBookingResult, LibraryReservation, LibraryReservationAction, LibrarySeat, LibraryState, SeatSearch, SeatSelection } from '../shared/library.ts'
import { isSignInNotice, LmcAssignmentDeclarationError, LMC_SUBMISSION_TYPES, type LmcAssignmentUpload, type LmcNotificationAttachment, type LmcNotificationRange, type LmcState } from '../shared/lmc.ts'
import { academicTermOn, beijingDate, calendarOn, examWeekOn, NON_TEACHING_DAY } from '../shared/academic-calendar.ts'
import { academicLabel, gradeHeading, gradeLabels, lmcGradeRow } from '../shared/i18n/academic.ts'
import { bookingStatus, msg, redactedText } from '../shared/i18n/index.ts'
import { libraryNowWindow } from '../shared/library-time.ts'
import { LibraryError } from '../providers/library.ts'
import { ebridgeTimetableForDate } from '../shared/ebridge-timetable.ts'
import { amsRelativeDays, attendanceForDay, matchModuleAttendance, moduleAttendanceLabels } from '../shared/module-attendance.ts'
import type { AutoRelogin } from '../services/auto-relogin.ts'
import { LmcSavePathError } from '../infrastructure/lmc-save-path.ts'
import { UploadFileError } from '../infrastructure/upload-file.ts'
import { MailError } from '../providers/outlook-mail.ts'
import type { MailListInput, MailLookup, MailState, OutgoingMail } from '../shared/mail.ts'

export interface CampusSources {
  ams: { getState(): AmsState; refresh(userInitiated?: boolean, recover?: boolean): Promise<void>; loadScheduleAttendance(date: string, ebridge: EbridgeState): Promise<void> }
  ebridge: { getState(): EbridgeState; refresh(recover?: boolean): Promise<void>; loadGrades(): Promise<void> }
  library: {
    getState(): LibraryState
    refresh(): Promise<void>
    checkBookingPermission(): Promise<void>
    readSeats(query: SeatSearch): Promise<{ query: SeatSearch; seats: LibrarySeat[]; fetchedAt: string }>
    getReservations(date: string): Promise<LibraryReservation[]>
    operateReservation?(input: { id: string; action: LibraryReservationAction }, date: string): Promise<LibraryBookingResult>
    agentBookings: { get(id: string): AgentBooking | undefined; request(selection: SeatSelection, seat: string): AgentBooking | null }
  }
  lmc?: {
    getState(): LmcState
    refresh(): Promise<void>
    loadCourse(id: string): Promise<void>
    loadCourseGrades(id: string): Promise<void>
    loadActivityResult(id: string, refresh?: boolean): Promise<void>
    loadFolder(id: string): Promise<void>
    readNotificationRange(since: number): Promise<LmcNotificationRange>
    loadNotificationAttachments?(id: string): Promise<LmcNotificationAttachment[] | null>
    startDownload(id: string, savePath?: string, notificationId?: string): Promise<string | null>
    uploadAssignment?(activityId: string, filePath: string, submit?: boolean): Promise<LmcAssignmentUpload>
  }
  mail?: {
    getState(): MailState
    list(input: MailListInput): Promise<Record<string, unknown>>
    get(input: MailLookup): Promise<Record<string, unknown>>
    send(input: OutgoingMail): Promise<void>
  }
}
export type CampusSource = Exclude<keyof CampusSources, 'mail'>
type CampusConnectionSource = keyof CampusSources
export interface SeatWindowInput { floorId: number; date?: string; start?: string; end?: string }
export type ReserveSeatInput = { requestId: string } | (SeatWindowInput & ({ seatId: number } | { seatNumber: string }) & { title?: string; memo?: string })
type LmcCourseDownload = { courseId: string; savePath?: string } & ({ fileId: string } | { fileName: string; folderId?: string; path?: string })
export type LmcDownloadInput = { downloadId: string } | LmcCourseDownload | { notificationId: string; fileId: string; savePath?: string }
type MailSendInput = OutgoingMail | { sendId: string }
interface MailSendRecord {
  id: string
  status: 'sending' | 'sent' | 'failed' | 'unconfirmed'
  code: string | null
  message: string | null
  updatedAt: number
}
export interface QueryResult {
  ok: boolean
  code: string | null
  message: string | null
  source: string
  timezone: 'Asia/Shanghai'
  fetchedAt: string | null
  stale: boolean
  complete: boolean
  data: Record<string, unknown> | null
}
export const MCP_CACHE_MAX_AGE = 5 * 60_000

function validDate(date: string): boolean {
  const time = Date.parse(`${date}T00:00:00Z`)
  return /^20\d{2}-\d{2}-\d{2}$/.test(date) && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date
}
// Error descriptions can contain upstream URLs. Never forward session links.
const safeMessage = (message: string | null): string | null => message?.replace(/https?:\/\/[^\s<>]+/gi, '[学校链接]') ?? null
const calendarIssue = (message: string | null): string | null => message === NON_TEACHING_DAY ? null : message
const canConnect = (phase: ConnectionPhase): boolean => phase === 'idle' || canRetrySchoolLogin(phase)
const semesterNumber = (period: string): number | null => Number(period.trim().match(/^(?:SEM(?:ESTER)?\s*)?([12])$/i)?.[1]) || null
const yearKey = (year: string): string => year.trim().replace(/^(20\d{2})\/20(\d{2})$/, '$1/$2')

function subtractMonths(date: string, months: number): string {
  const time = new Date(`${date}T00:00:00Z`)
  const day = time.getUTCDate()
  time.setUTCDate(1)
  time.setUTCMonth(time.getUTCMonth() - months + 1, 0)
  time.setUTCDate(Math.min(day, time.getUTCDate()))
  return time.toISOString().slice(0, 10)
}

export class CampusQueries {
  private sources: CampusSources
  private now: () => number
  private pending = new Map<string, Promise<void>>()
  private revision = 0
  private notBefore = 0
  private mailSends = new Map<string, MailSendRecord>()
  private activeMailSend: string | null = null
  private relogin?: AutoRelogin
  private readonly connect: Partial<Record<CampusConnectionSource, () => Promise<void>>>
  constructor(sources: CampusSources, now: () => number = Date.now, relogin?: AutoRelogin,
    connect: Partial<Record<CampusConnectionSource, () => Promise<void>>> = {}) {
    this.sources = sources; this.now = now; this.relogin = relogin; this.connect = connect
  }

  cancelPending(): void { this.revision++; this.pending.clear() }
  invalidate(): void { this.cancelPending(); this.notBefore = this.now(); this.mailSends.clear() }

  private usable(stamp: string | null): boolean {
    return !!stamp && Number.isFinite(Date.parse(stamp)) && Date.parse(stamp) > this.notBefore
  }
  private result(source: string, phase: ConnectionPhase, stamp: string | null, issue: string | null, data: Record<string, unknown> | null, code: string | null = null): QueryResult {
    return {
      ok: code === null, code, message: msg(safeMessage(issue)), source, timezone: 'Asia/Shanghai', fetchedAt: stamp,
      stale: !this.usable(stamp) || this.now() - Date.parse(stamp!) > MCP_CACHE_MAX_AGE || phase !== 'connected' || !!issue,
      complete: code === null && !issue && phase === 'connected', data
    }
  }
  private unavailable(source: string, phase: ConnectionPhase, message: string, code = 'data_unavailable'): QueryResult {
    return this.result(source, phase, null, message, null, code)
  }
  private async once(key: string, operation: () => Promise<void>): Promise<void> {
    let task = this.pending.get(key)
    if (!task) {
      task = operation().finally(() => { if (this.pending.get(key) === task) this.pending.delete(key) })
      this.pending.set(key, task)
    }
    await task
  }
  private async guarded(operation: () => Promise<QueryResult>): Promise<QueryResult> {
    const revision = this.revision
    try {
      const result = await operation()
      return revision === this.revision ? result : this.unavailable('campus', 'idle', '学校账号已变化，请等待应用重新读取数据。', 'account_changed')
    } catch {
      return revision === this.revision
        ? this.unavailable('campus', 'error', '查询未能完成，请在桌面应用查看连接状态后重试。', 'query_failed')
        : this.unavailable('campus', 'idle', '学校账号已变化，请等待应用重新读取数据。', 'account_changed')
    }
  }
  private date(value?: string): string | null {
    if (value === undefined || value === 'today') return beijingDate(this.now())
    if (value === 'yesterday' || value === 'tomorrow') return amsRelativeDays(this.now()).find(day => day.offset === (value === 'yesterday' ? -1 : 1))!.date
    return validDate(value) ? value : null
  }
  private phase(source: CampusConnectionSource): ConnectionPhase {
    return source === 'library' ? this.sources.library.getState().booking.phase : this.sources[source]?.getState().phase ?? 'idle'
  }
  private readLive<T>(source: CampusSource, read: () => Promise<T>, afterReconnect = read): Promise<T | undefined> {
    if (this.relogin) return this.relogin.read(source, read, afterReconnect)
    return this.phase(source) === 'connected' ? read() : Promise.resolve(undefined)
  }
  private loginNeeded(source: string, phase: ConnectionPhase, fallback: string): QueryResult {
    const message = phase === 'authenticating' || phase === 'loading' ? '学校连接正在恢复，请稍后重试。'
      : phase === 'verification-required' ? '请在桌面应用的学校窗口完成验证后重试。'
      : phase === 'manual-login-required' ? '可调用 reconnect_source 自动重试，或在桌面应用手动登录。' : fallback
    return this.unavailable(source, phase, message, 'not_connected')
  }

  private refreshOverview(source: 'ams' | 'ebridge' | 'lmc'): Promise<void> {
    return this.once(source, async () => {
      const read = () => source === 'ams' ? this.sources.ams.refresh(true, false)
        : source === 'ebridge' ? this.sources.ebridge.refresh(false) : this.sources.lmc!.refresh()
      // Establishing the connection already reads the overview.
      await this.readLive(source, read, async () => {})
    })
  }
  private async refresh(source: 'ams' | 'ebridge', enabled: boolean): Promise<string | null> {
    if (enabled) {
      try { await this.refreshOverview(source) }
      catch { return `${source === 'ams' ? 'AMS' : 'eBridge'} 刷新未完成，保留先前可用结果。` }
    }
    return null
  }

  getConnectionStatus(serverVersion?: string): QueryResult {
    const ams = this.sources.ams.getState(), ebridge = this.sources.ebridge.getState(), library = this.sources.library.getState()
    const today = beijingDate(this.now())
    const calendar = calendarOn(today, ebridge.calendar.years)
    const status = (phase: ConnectionPhase) => ({
      phase, connected: phase === 'connected',
      needsLogin: ['credentials-required', 'expired', 'verification-required', 'manual-login-required', 'idle'].includes(phase) ? true : phase === 'connected' ? false : null,
      needsVerification: phase === 'verification-required',
      action: msg(phase === 'connected' ? null : phase === 'verification-required' ? '在桌面应用的学校窗口完成验证。' : phase === 'credentials-required' ? '在桌面应用首页设置学校账号。' : canConnect(phase) ? '可调用 reconnect_source 自动重试。' : '连接正在进行，请稍后查询状态。')
    })
    return this.result('campus', 'connected', new Date(this.now()).toISOString(), null, {
      checkedAt: new Date(this.now()).toISOString(),
      ...(serverVersion ? { serverVersion, integrations: integrationVersions(serverVersion) } : {}),
      academicCalendar: {
        source: 'XJTLU Student Academic Calendar', date: today, year: calendar?.year ?? null,
        examWeek: examWeekOn(today, ebridge.calendar.years), fetchedAt: calendar?.fetchedAt ?? null,
        loading: ebridge.calendar.loading, message: msg(ebridge.calendar.issue)
      },
      ams: { ...status(ams.phase), timetableAt: ams.fetchedAt, attendanceSummaryAt: ams.moduleSnapshot?.fetchedAt ?? null },
      ebridge: { ...status(ebridge.phase), coursesAt: ebridge.coursesAt, timetableAt: ebridge.timetableAt, examsAt: ebridge.examsAt },
      // Public floor metadata being ready does not imply an authenticated session.
      library: { ...status(library.booking.phase), floorsAt: library.fetchedAt, bookingSuspension: library.bookingSuspension },
      ...(this.sources.lmc ? { lmc: (() => { const state = this.sources.lmc!.getState(); return { ...status(state.phase), coursesAt: state.coursesAt, notificationsAt: state.notificationsAt, submitEnabled: state.submitEnabled } })() } : {}),
      ...(this.sources.mail ? { mail: (() => { const state = this.sources.mail!.getState(); return { ...status(state.phase), sendEnabled: state.sendEnabled, message: msg(safeMessage(state.message)) } })() } : {})
    })
  }

  reconnectSource(source: CampusConnectionSource): Promise<QueryResult> {
    return this.guarded(async () => {
      const connect = this.connect[source]
      if (!connect) return this.unavailable(source, this.phase(source), '此服务的自动连接暂不可用。', 'not_connected')
      const started = canConnect(this.phase(source))
      if (started) {
        try { await this.once(`connect:${source}`, connect) }
        catch { return this.unavailable(source, this.phase(source), '未能启动学校连接，请在桌面应用检查。', 'connection_failed') }
      }
      const phase = this.phase(source)
      const data = { phase, connected: phase === 'connected', started }
      const stamp = new Date(this.now()).toISOString()
      if (phase === 'connected') return this.result(source, phase, stamp, null, data)
      if (phase === 'authenticating' || phase === 'loading') {
        return this.result(source, phase, stamp, '连接正在进行，请用 get_connection_status 查询结果。', data)
      }
      const message = phase === 'verification-required' ? '请在桌面应用的学校窗口完成验证。'
        : phase === 'credentials-required' ? '请在桌面应用设置学校账号。'
          : '本次重连未完成，请在桌面应用查看登录提示。'
      return this.result(source, phase, stamp, message, data, 'not_connected')
    })
  }

  private mailOperation(operation: (mail: NonNullable<CampusSources['mail']>) => Promise<Record<string, unknown>>): Promise<QueryResult> {
    return this.guarded(async () => {
      const mail = this.sources.mail
      if (!mail) return this.unavailable('mail', 'idle', '请在桌面应用连接西浦邮箱。', 'not_connected')
      try {
        const data = await operation(mail)
        return this.result('mail', 'connected', new Date(this.now()).toISOString(), null, data)
      } catch (error) {
        const issue = error instanceof MailError ? error : new MailError('mail_operation_failed', '邮箱操作未完成。')
        return this.result('mail', mail.getState().phase, null, issue.message, null, issue.code)
      }
    })
  }

  getEmailList(input: MailListInput): Promise<QueryResult> {
    return this.mailOperation(mail => mail.list(input))
  }

  getEmailInformation(input: MailLookup): Promise<QueryResult> {
    return this.mailOperation(mail => mail.get(input))
  }

  private mailSendResult(record: MailSendRecord): QueryResult {
    return {
      ...this.result('mail', 'connected', new Date(record.updatedAt).toISOString(), record.message, {
        sendId: record.id, status: record.status, sent: record.status === 'sent' ? true : record.status === 'failed' ? false : null
      }, record.code),
      complete: record.status === 'sent' || record.status === 'failed', stale: false
    }
  }

  sendEmail(input: MailSendInput): Promise<QueryResult> {
    return this.guarded(async () => {
      const now = this.now()
      for (const [id, record] of this.mailSends) {
        if (record.status !== 'sending' && now - record.updatedAt > 30 * 60_000) this.mailSends.delete(id)
      }
      if ('sendId' in input) {
        const record = this.mailSends.get(input.sendId)
        if (record) return this.mailSendResult(record)
        return this.result('mail', this.phase('mail'), null, '找不到这次发送的状态。请先在 Outlook 核对已发送、发件箱和草稿，避免重复发送。',
          { sendId: input.sendId, status: 'unconfirmed', sent: null }, 'mail_send_not_found')
      }
      const mail = this.sources.mail
      if (!mail) return this.unavailable('mail', 'idle', '请在桌面应用连接西浦邮箱。', 'not_connected')
      if (!mail.getState().sendEnabled) return this.result('mail', mail.getState().phase, null,
        '请在「账号与设置 → Agent 操作权限」开启邮件发送。', { status: 'failed', sent: false }, 'send_disabled')
      if (this.activeMailSend) return this.result('mail', mail.getState().phase, null,
        '上一封邮件仍在发送。请用上一次返回的 sendId 查询结果。', { status: 'failed', sent: false }, 'mail_busy')

      const id = randomUUID()
      const record: MailSendRecord = { id, status: 'sending', code: null, updatedAt: now,
        message: 'Outlook 正在发送。启用撤消发送时会等待约 30 秒。请用 sendId 查询结果。' }
      if (this.mailSends.size >= 32) {
        const oldest = this.mailSends.keys().next().value
        if (oldest) this.mailSends.delete(oldest)
      }
      this.mailSends.set(id, record)
      this.activeMailSend = id
      void Promise.resolve().then(() => mail.send(input)).then(() => {
        record.status = 'sent'
        record.message = null
      }, error => {
        const issue = error instanceof MailError ? error : new MailError('delivery_unknown', '未能确认 Outlook 的发送结果。请先核对已发送邮件、发件箱和草稿。')
        record.status = issue.code === 'delivery_unknown' ? 'unconfirmed' : 'failed'
        record.code = issue.code
        record.message = issue.message
      }).finally(() => {
        record.updatedAt = this.now()
        if (this.activeMailSend === id) this.activeMailSend = null
      })
      return this.mailSendResult(record)
    })
  }

  refreshSource(source: CampusSource): Promise<QueryResult> {
    return this.guarded(async () => {
      if (source === 'library') return this.getLibraryOverview({ refresh: true })
      const service = this.sources[source]
      if (!service) return this.unavailable(source, 'idle', '数据来源尚未启用。')
      const before = service.getState().phase
      let issue: string | null = null
      try { await this.refreshOverview(source) }
      catch { issue = '刷新未完成。' }
      const state = service.getState()
      if (state.phase !== 'connected' && (before !== 'connected' || state.phase !== 'error')) {
        return this.loginNeeded(source, state.phase, '请先在桌面应用连接此服务。')
      }
      let timestamps: Record<string, string | null>
      if ('coursesComplete' in state) {
        timestamps = { courses: state.coursesAt, notifications: state.notificationsAt }
        issue ??= state.issues.courses || state.issues.notifications || (!state.coursesComplete ? '课程列表尚未读取完整。' : null)
      } else if ('examsAt' in state) {
        timestamps = { courses: state.coursesAt, timetable: state.timetableAt, exams: state.examsAt }
        issue ??= state.issues.courses || state.issues.timetable || state.issues.exams
      } else if ('moduleSnapshot' in state) {
        timestamps = { timetable: state.fetchedAt, attendanceSummary: state.moduleSnapshot?.fetchedAt ?? null }
        issue ??= state.issues.modules || (!state.moduleSnapshot ? '签到率尚未读取。' : null)
      } else return this.unavailable(source, 'error', '未知数据来源。')
      const latest = Object.values(timestamps).filter((stamp): stamp is string => this.usable(stamp)).sort().at(-1) ?? null
      if (state.phase !== 'connected' || !latest) issue ??= '来源尚未返回可用数据，请在桌面应用检查连接。'
      return this.result(source, state.phase, latest, issue, { timestamps }, state.phase !== 'connected' || !latest ? 'refresh_failed' : null)
    })
  }

  getModules(input: { refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const issue = await this.refresh('ebridge', !!input.refresh)
      const state = this.sources.ebridge.getState()
      if (!this.usable(state.coursesAt)) return this.unavailable('eBridge Modules', state.phase, '尚未读取课程列表，请先在桌面应用连接 eBridge。')
      const term = academicTermOn(beijingDate(this.now()), state.calendar.years)
      const year = term?.year ?? state.timetableTerm?.year ?? state.courses.map(course => yearKey(course.year)).filter(year => /^20\d{2}\/\d{2}$/.test(year)).sort().at(-1) ?? null
      const modules = state.courses.filter(course => !year || !course.year || yearKey(course.year) === year).map(course => ({
        moduleCode: course.code, title: redactedText(course.title), year: course.year, semester: academicLabel(course.semester), credits: course.credits, status: academicLabel(course.status)
      }))
      return this.result('eBridge Modules', state.phase, state.coursesAt, state.issues.courses || issue, { year, modules })
    })
  }

  getGrades(input: { scope?: 'current' | 'all'; refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const source = 'eBridge Academic Records'
      const service = this.sources.ebridge
      let state = service.getState()
      const scope = input.scope ?? 'current'
      let issue: string | null = null
      if (input.refresh || !this.usable(state.grades.recordsAt) || !this.usable(state.grades.componentsAt)) {
        try { await this.once('ebridge:grades', async () => { await this.readLive('ebridge', () => service.loadGrades()) }) }
        catch { issue = '成绩未能更新，保留先前可用结果。' }
        state = service.getState()
      }
      const { grades } = state
      const recordsAt = this.usable(grades.recordsAt) ? grades.recordsAt : null
      const componentsAt = this.usable(grades.componentsAt) ? grades.componentsAt : null
      if (!recordsAt && !componentsAt) return this.unavailable(source, state.phase, issue || state.issues.grades || '尚未读取成绩，请先连接 eBridge。')
      const term = scope === 'current' ? academicTermOn(beijingDate(this.now()), state.calendar.years) ?? state.timetableTerm : null
      if (scope === 'current' && !term) return this.unavailable(source, state.phase, '无法确认当前学期，请刷新 eBridge 或查询所有成绩。', 'term_unavailable')
      const records = (recordsAt ? grades.records : []).filter(row => !term || yearKey(row.year) === term.year && semesterNumber(row.period) === term.semester)
      const recentComponents = componentsAt ? grades.components : []
      const registered = this.usable(state.coursesAt) ? state.courses : []
      const periods = new Map<string, Set<number>>()
      if (term) {
        for (const row of [...registered.map(course => ({ ...course, period: course.semester })), ...(recordsAt ? grades.records : [])]) {
          if (yearKey(row.year) !== term.year) continue
          const semester = semesterNumber(row.period)
          if (!semester) continue
          const key = row.code.toUpperCase().replace(/\s+/g, '')
          const existing = periods.get(key) ?? new Set<number>()
          existing.add(semester)
          periods.set(key, existing)
        }
      }
      let unmatchedModules = 0
      const componentMarks = recentComponents.filter(row => {
        if (!term) return true
        if (row.year && yearKey(row.year) !== term.year) return false
        const termNumbers = periods.get(row.code.toUpperCase().replace(/\s+/g, ''))
        const period = semesterNumber(row.period)
        if (period) return period === term.semester && yearKey(row.year) === term.year
        if (!row.year || termNumbers?.size !== 1) { unmatchedModules++; return false }
        return termNumbers.has(term.semester)
      })
      const issues = [issue, grades.issues.records, grades.issues.components,
        !recordsAt || !componentsAt ? '分项成绩或完整记录尚未读齐。' : null,
        unmatchedModules ? `${unmatchedModules} 门课的分项成绩尚无法确认学期，可在所有成绩中查看。` : null].filter(Boolean).join(' ') || null
      return this.result(source, state.phase, [recordsAt, componentsAt].filter((stamp): stamp is string => !!stamp).sort()[0], issues,
        { scope, term, recordsAt, componentsAt, records: records.map(gradeLabels), componentMarks: componentMarks.map(gradeLabels) })
    })
  }

  getTimetable(input: { date?: string; refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const date = this.date(input.date)
      if (!date) return this.unavailable('eBridge Timetable', 'error', '日期应为有效的 YYYY-MM-DD，或 today、yesterday、tomorrow。', 'invalid_date')
      const refreshIssue = await this.refresh('ebridge', !!input.refresh)
      const state = this.sources.ebridge.getState()
      if (!this.usable(state.timetableAt)) return this.unavailable('eBridge Timetable', state.phase, '尚无可用课表，请先在桌面应用连接或刷新 eBridge。')
      const day = ebridgeTimetableForDate(state, date)
      if (!day.known) return this.unavailable('eBridge Timetable', state.phase, day.message ?? '无法确认该日期的课表。', 'calendar_unavailable')
      return this.result('eBridge Timetable', state.phase, state.timetableAt, state.issues.timetable || refreshIssue || calendarIssue(day.message) || state.calendar.issue, {
        date, teachingWeek: day.week, term: state.timetableTerm, calendarNote: msg(day.message),
        examWeek: examWeekOn(date, state.calendar.years), calendarFetchedAt: calendarOn(date, state.calendar.years)?.fetchedAt ?? null,
        courses: day.rows.map(row => ({ moduleCode: row.code, title: row.title, date, time: row.time, room: row.room, teachingGroup: row.group, type: academicLabel(row.type) }))
      })
    })
  }

  getExams(input: { date?: string; refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const date = input.date === undefined ? undefined : this.date(input.date)
      if (date === null) return this.unavailable('eBridge Examinations', 'error', '考试日期无效。', 'invalid_date')
      const refreshIssue = await this.refresh('ebridge', !!input.refresh)
      const state = this.sources.ebridge.getState()
      if (!this.usable(state.examsAt)) return this.unavailable('eBridge Examinations', state.phase, '尚未读取考试表，请先在桌面应用连接或刷新 eBridge。')
      const unknown = state.exams.some(exam => !exam.dateKey)
      return this.result('eBridge Examinations', state.phase, state.examsAt, state.issues.exams || refreshIssue || (unknown ? '部分考试日期无法识别，请在桌面应用核对原表。' : null), {
        date: date ?? null,
        ...(date && { examWeek: examWeekOn(date, state.calendar.years), calendarFetchedAt: calendarOn(date, state.calendar.years)?.fetchedAt ?? null }),
        exams: state.exams.filter(exam => !date || exam.dateKey === date).sort(compareExams).map(exam => ({
          moduleCode: exam.code, title: exam.title, date: exam.dateKey, sourceDate: exam.date, day: academicLabel(exam.day),
          admissionTime: exam.admissionTime, startTime: exam.startTime, duration: exam.duration, room: exam.room, seat: exam.seat, area: exam.area, entrance: exam.entrance
        }))
      })
    })
  }

  getAttendanceSummary(input: { refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const refreshIssue = await this.refresh('ams', !!input.refresh)
      const state = this.sources.ams.getState(), snapshot = state.moduleSnapshot
      if (!snapshot || !this.usable(snapshot.fetchedAt)) return this.unavailable('AMS Module', state.phase, '尚无签到率数据，请先在桌面应用连接或刷新 AMS。')
      return this.result('AMS Module', state.phase, snapshot.fetchedAt, state.issues.modules || refreshIssue, {
        term: snapshot.term, overallAttendanceRate: snapshot.overallAttendanceRate, rateUnit: 'percent',
        courses: snapshot.modules.map(module => ({ moduleCode: module.code, title: module.title, attendanceRate: module.attendanceRate, classHours: module.classHours, attendedHours: module.attendedHours, absentHours: module.absentHours, authorizedAbsenceHours: module.authorizedAbsenceHours }))
      })
    })
  }

  getAttendanceRecords(input: { date?: string; refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const date = this.date(input.date)
      if (!date) return this.unavailable('AMS Module Detail', 'error', '考勤日期无效。', 'invalid_date')
      const supportedDates = amsRelativeDays(this.now()).map(day => day.date)
      if (!supportedDates.includes(date)) return this.unavailable('AMS Module Detail', 'error', `单节考勤目前仅支持北京时间今天、昨天、明天：${supportedDates.join('、')}。`, 'unsupported_date')
      const refreshIssues = await Promise.all([this.refresh('ams', !!input.refresh), this.refresh('ebridge', !!input.refresh)])
      const ebridge = this.sources.ebridge.getState()
      if (!this.usable(ebridge.timetableAt)) return this.unavailable('AMS Module Detail', ebridge.phase, '需要先读取 eBridge Timetable，以确认当天课程、教室和教学组。')
      const day = ebridgeTimetableForDate(ebridge, date)
      if (!day.known || !ebridge.timetableTerm) return this.unavailable('AMS Module Detail', ebridge.phase, day.message ?? '无法确认当天课程。', 'calendar_unavailable')
      const term = { academicYear: ebridge.timetableTerm.year, semester: `SEM${ebridge.timetableTerm.semester}` }
      let state = this.sources.ams.getState()
      let cached = attendanceForDay(state, day, ebridge.timetableTerm)
      let recordIssue: string | null = null
      if (day.rows.length && (input.refresh || !this.usable(cached?.fetchedAt ?? null))) {
        try { await this.once(`records:${date}:${ebridge.timetableAt}`, async () => { await this.readLive('ams', () => this.sources.ams.loadScheduleAttendance(date, ebridge)) }) }
        catch { recordIssue = '单节考勤未能更新，保留先前可用结果。' }
        state = this.sources.ams.getState()
        cached = attendanceForDay(state, day, ebridge.timetableTerm)
      }
      const snapshot = cached && this.usable(cached.fetchedAt) ? cached : null
      const matches = matchModuleAttendance(day.rows.map(row => ({ moduleCode: row.code, date, time: row.time, teachingGroup: `${row.type} ${row.group}` })), snapshot?.records ?? [])
      const issue = [...refreshIssues, recordIssue, ebridge.issues.timetable, calendarIssue(day.message), ebridge.calendar.issue, snapshot?.issue, snapshot?.loading ? '单节考勤仍在读取。' : null, !snapshot && day.rows.length ? '尚未取得该日期的 AMS Module 考勤记录，不推断出勤状态。' : null].filter(Boolean).join(' ') || null
      const result = this.result('AMS Module Detail + eBridge Timetable', state.phase, snapshot?.fetchedAt ?? null, issue, {
        date, term, timetableAt: ebridge.timetableAt, supportedDates, calendarNote: msg(day.message),
        records: day.rows.map((row, index) => {
          const record = matches[index], attendance = record?.attendance ?? (snapshot ? 'unmatched' : 'unavailable')
          return { moduleCode: row.code, title: row.title, date, time: row.time, room: row.room, teachingGroup: row.group, attendance, attendanceLabel: msg(moduleAttendanceLabels[attendance]), signTime: record?.attendance === 'present' ? record.signTime || null : null }
        })
      }, !snapshot && day.rows.length ? 'data_unavailable' : null)
      result.complete &&= ebridge.phase === 'connected' && matches.every(Boolean)
      if (!day.rows.length) { result.fetchedAt = ebridge.timetableAt; result.stale = this.now() - Date.parse(ebridge.timetableAt!) > MCP_CACHE_MAX_AGE || !!issue || ebridge.phase !== 'connected'; result.complete = !issue && ebridge.phase === 'connected' }
      return result
    })
  }

  getLibraryOverview(input: { refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const service = this.sources.library
      const before = service.getState()
      if (input.refresh || !before.fetchedAt || this.now() - Date.parse(before.fetchedAt) > MCP_CACHE_MAX_AGE) {
        await this.once('library', () => service.refresh())
      }
      const state = service.getState()
      if (!state.fetchedAt) return this.unavailable('Seatbookings', 'error', state.message)
      return this.result('Seatbookings', 'connected', state.fetchedAt, state.phase === 'error' ? state.message : null, {
        floors: state.floors.map(({ id, campus, name, free, total }) => ({ floorId: id, campus, name, free, total })),
        updated: state.fetchedAt !== before.fetchedAt, retryAt: state.retryAt
      })
    })
  }

  private seatWindow(input: SeatWindowInput): SeatSearch | null {
    const date = this.date(input.date)
    if (!date) return null
    if (input.start !== undefined && input.end !== undefined) {
      if (input.end <= input.start || Date.parse(`${date}T${input.start}:00+08:00`) <= this.now()) return null
      return { floorId: input.floorId, date, start: input.start, end: input.end }
    }
    if (input.start !== undefined || input.end !== undefined || date !== beijingDate(this.now())) return null
    const window = libraryNowWindow(this.now())
    return window ? { floorId: input.floorId, ...window, startMode: 'now' } : null
  }
  private libraryFailure(error: unknown): QueryResult {
    const phase = this.sources.library.getState().booking.phase
    if (!(error instanceof LibraryError)) return this.unavailable('Seatbookings', phase, '图书馆查询未能完成，请在桌面应用检查连接。')
    if (error.kind === 'auth') return this.loginNeeded('Seatbookings', phase, error.message)
    const code = error.kind === 'booking-suspended' ? 'booking_suspended' : error.kind === 'validation' ? 'invalid_request' : error.kind === 'rate-limit' ? 'rate_limited' : 'data_unavailable'
    return this.unavailable('Seatbookings', phase, error.message, code)
  }

  private readLibrarySeats(query: SeatSearch, forBooking = false): Promise<Awaited<ReturnType<CampusSources['library']['readSeats']>> | undefined> {
    const service = this.sources.library
    return this.readLive('library', async () => {
      if (forBooking) await service.checkBookingPermission()
      if (!service.getState().fetchedAt) await this.once('library', () => service.refresh())
      return service.readSeats(query)
    })
  }

  getLibrarySeats(input: SeatWindowInput): Promise<QueryResult> {
    return this.guarded(async () => {
      const query = this.seatWindow(input)
      if (!query) return this.unavailable('Seatbookings', 'connected', '请输入有效的未来起止时间，或省略时间查询今天现在至 22:00。', 'invalid_time')
      try {
        const data = await this.readLibrarySeats(query)
        const { booking, bookingSuspension } = this.sources.library.getState()
        const phase = booking.phase
        if (!data) return this.loginNeeded('Seatbookings', phase, '请先在桌面应用连接图书馆账号。')
        const { query: used, seats, fetchedAt } = data
        return this.result('Seatbookings', phase, fetchedAt, null, {
          ...used, bookingSuspension, availableCount: seats.filter(seat => seat.available).length,
          seats: seats.map(({ id, name, ...seat }) => ({ seatId: id, seatNumber: name, ...seat }))
        })
      } catch (error) { return this.libraryFailure(error) }
    })
  }

  getLibraryReservations(input: { date?: string }): Promise<QueryResult> {
    return this.guarded(async () => {
      const service = this.sources.library, phase = service.getState().booking.phase
      const date = this.date(input.date)
      if (!date) return this.unavailable('Seatbookings', phase, '预约查询日期无效。', 'invalid_date')
      try {
        const reservations = await this.readLive('library', () => service.getReservations(date))
        const current = this.phase('library')
        if (!reservations) return this.loginNeeded('Seatbookings', current, '请先在桌面应用连接图书馆账号。')
        return this.result('Seatbookings', current, new Date(this.now()).toISOString(), null, {
          date, reservations: reservations.map(row => ({ ...row, status: bookingStatus(row.status) }))
        })
      } catch (error) { return this.libraryFailure(error) }
    })
  }

  operateLibraryReservation(input: { reservationId: string; action: LibraryReservationAction; date?: string }): Promise<QueryResult> {
    return this.guarded(async () => {
      const service = this.sources.library, source = 'Seatbookings', date = this.date(input.date)
      const phase = this.phase('library')
      if (!date) return this.unavailable(source, phase, '预约日期无效。', 'invalid_date')
      if (!service.operateReservation) return this.unavailable(source, phase, '图书馆暂离和签退尚未启用。')
      if (phase !== 'connected' && !await this.relogin?.ensureConnected('library')) {
        return this.loginNeeded(source, this.phase('library'), '请先在桌面应用连接图书馆账号。')
      }
      const attempt = await service.operateReservation({ id: input.reservationId, action: input.action }, date)
      const data = { date, reservationId: input.reservationId, action: input.action, performed: attempt.uncertain ? null : attempt.ok }
      return this.result(source, this.phase('library'), new Date(this.now()).toISOString(), attempt.ok ? null : attempt.message, data,
        attempt.ok ? null : attempt.uncertain ? 'reservation_action_unconfirmed' : 'reservation_action_failed')
    })
  }

  reserveLibrarySeat(input: ReserveSeatInput): Promise<QueryResult> {
    const revision = this.revision
    return this.guarded(async () => {
      const service = this.sources.library, state = service.getState(), phase = state.booking.phase
      let request: AgentBooking | null | undefined
      if ('requestId' in input) {
        request = service.agentBookings.get(input.requestId)
        if (!request) return this.unavailable('Seatbookings', phase, '未找到该预约请求。', 'request_not_found')
      } else {
        const query = this.seatWindow(input)
        if (!query) return this.unavailable('Seatbookings', phase, '请输入有效的未来起止时间，或省略时间预约今天现在至 22:00。', 'invalid_time')
        try {
          const data = await this.readLibrarySeats(query, true)
          if (!data) return this.loginNeeded('Seatbookings', this.phase('library'), '请先在桌面应用连接图书馆账号。')
          const { query: used, seats } = data
          const matches = seats.filter(seat => 'seatId' in input ? seat.id === input.seatId : seat.name.trim().toLowerCase() === input.seatNumber.toLowerCase())
          if (matches.length !== 1) return this.unavailable('Seatbookings', phase, '未能唯一匹配楼层和座位，请先查询座位并使用对应的 seatId。', 'seat_not_found')
          const [seat] = matches
          if (!seat.available) return this.unavailable('Seatbookings', phase, '该座位在所选时段不可预约。', 'seat_unavailable')
          if (revision !== this.revision) return this.unavailable('Seatbookings', 'idle', '学校账号已变化。', 'account_changed')
          request = service.agentBookings.request({ ...used, seatId: seat.id, title: input.title ?? '', memo: input.memo ?? '' }, seat.name)
          if (!request) return this.unavailable('Seatbookings', phase, '桌面应用已有预约请求等待处理。', 'booking_busy')
        } catch (error) { return this.libraryFailure(error) }
      }
      const { id, seat, phase: status, expiresAt, selection, message } = request
      const pending = status === 'pending' || status === 'submitting' || status === 'verification-required'
      return {
        ...this.result('Seatbookings', 'connected', new Date(this.now()).toISOString(), status === 'completed' ? null : message,
          { requestId: id, status, seat, floorId: selection.floorId, date: selection.date, start: selection.start, end: selection.end, expiresAt,
            booked: status === 'completed' ? true : pending || status === 'uncertain' ? null : false },
          pending || status === 'completed' ? null : status),
        complete: !pending && status !== 'uncertain', stale: false
      }
    })
  }

  getLmcNotification(input: { from?: string; to?: string; includeSignIn?: boolean; notificationId?: string }): Promise<QueryResult> {
    return this.guarded(async () => {
      const source = 'Learning Mall Core Notifications', service = this.sources.lmc
      if (input.notificationId) {
        const { notificationId } = input
        if (!service?.loadNotificationAttachments) return this.unavailable(source, 'idle', 'LMC 公告附件暂不可用。')
        let attachments: LmcNotificationAttachment[] | null | undefined
        try { attachments = await this.readLive('lmc', () => service.loadNotificationAttachments!(notificationId)) }
        catch { return this.unavailable(source, service.getState().phase, '公告附件未能读取，请检查 LMC 连接或打开学校原文。', 'attachment_read_failed') }
        const phase = service.getState().phase
        if (attachments === undefined) return this.loginNeeded(source, phase, '请先在桌面应用连接 Learning Mall Core。')
        if (attachments === null) return this.unavailable(source, phase, '请先读取带附件入口的 LMC 通知。', 'notification_not_found')
        return this.result(source, phase, new Date(this.now()).toISOString(), null, { notificationId, attachments })
      }
      const today = beijingDate(this.now()), oldest = subtractMonths(today, 4)
      const from = input.from ?? oldest, to = input.to ?? today
      if (!validDate(from) || !validDate(to) || from < oldest || from > to || to > today) {
        return this.unavailable(source, 'error', `请指定北京时间 ${oldest} 至 ${today} 内的有效日期范围。`, 'invalid_date_range')
      }
      if (!service) return this.loginNeeded(source, 'idle', '请先在桌面应用连接 Learning Mall Core。')
      const range = await this.readLive('lmc', () => service.readNotificationRange(Date.parse(`${from}T00:00:00+08:00`)))
      const phase = service.getState().phase
      if (!range || (!this.usable(range.fetchedAt) && phase !== 'connected')) return this.loginNeeded(source, phase, '请先在桌面应用连接 Learning Mall Core。')
      if (!this.usable(range.fetchedAt)) return this.unavailable(source, phase, range.issue || '尚未读取通知。')
      let undatedCount = 0, hiddenSignInCount = 0
      const notifications = range.notifications.filter(item => {
        const time = item.createdAt ? Date.parse(item.createdAt) : NaN
        if (!Number.isFinite(time)) { undatedCount++; return false }
        const day = beijingDate(time)
        if (day < from || day > to) return false
        if (!input.includeSignIn && isSignInNotice(item.title)) { hiddenSignInCount++; return false }
        return true
      }).sort((a, b) => b.createdAt!.localeCompare(a.createdAt!))
      const issue = range.issue || (!range.complete ? '通知未全部读取。' : undatedCount ? '部分通知未提供可识别的时间。' : null)
      return this.result(source, phase, range.fetchedAt, issue, {
        from, to, hiddenSignInCount,
        notifications: notifications.map(item => ({...item, title: redactedText(item.title), body: redactedText(item.body)}))
      })
    })
  }

  listLmcModules(input: { refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const source = 'Learning Mall Core Courses', service = this.sources.lmc
      if (!service) return this.unavailable(source, 'idle', 'Learning Mall Core 尚未启用。')
      let state = service.getState()
      let issue: string | null = null
      if (input.refresh || !this.usable(state.coursesAt)) {
        try { await this.refreshOverview('lmc') }
        catch { issue = 'LMC 课程列表未能更新，保留先前可用结果。' }
        state = service.getState()
      }
      if (!this.usable(state.coursesAt)) return this.unavailable(source, state.phase, state.issues.courses || issue || '请先在桌面应用连接 Learning Mall Core。')
      return this.result(source, state.phase, state.coursesAt, state.issues.courses || issue || (!state.coursesComplete ? '学校课程列表尚未全部读取。' : null),
        { courses: state.courses.map(({ id, title, shortName }) => ({ courseId: id, title: redactedText(title), shortName: redactedText(shortName) })) })
    })
  }

  getModuleContents(input: { courseId: string; folderId?: string; refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const source = 'Learning Mall Core Module', service = this.sources.lmc
      if (!service) return this.unavailable(source, 'idle', 'Learning Mall Core 尚未启用。')
      let state = service.getState()
      const course = state.courses.find(item => item.id === input.courseId)
      if (!course || !this.usable(state.coursesAt)) return this.unavailable(source, state.phase, '请先读取 LMC 课程列表并选择返回的 courseId。', 'course_not_found')
      let issue: string | null = null
      if (!this.usable(state.modules[course.id]?.fetchedAt) || input.refresh && !input.folderId) {
        try { await this.once(`lmc:course:${course.id}`, async () => { await this.readLive('lmc', () => service.loadCourse(course.id)) }) }
        catch { issue = '课程目录未能更新，保留先前可用结果。' }
        state = service.getState()
      }
      const module = state.modules[course.id]
      if (!this.usable(module?.fetchedAt)) return this.unavailable(source, state.phase, issue || module?.issue || '课程目录尚未读取，请确认 LMC 已连接。')
      if (!input.folderId) {
        return this.result(source, state.phase, module.fetchedAt, module.issue || issue, {
          courseId: course.id, title: redactedText(course.title),
          activities: module.activities.map(({ id, ...activity }) => ({ ...activity, title: redactedText(activity.title), section: redactedText(activity.section), activityId: id, fileId: activity.downloadable ? id : null, folderId: activity.type === 'folder' ? id : null }))
        })
      }
      const folderId = input.folderId
      if (!module.activities.some(row => row.id === folderId && row.type === 'folder')) return this.unavailable(source, state.phase, '未找到该课程的文件夹。', 'folder_not_found')
      if (input.refresh || !this.usable(module.folders[folderId]?.fetchedAt)) {
        try { await this.once(`lmc:folder:${folderId}`, async () => { await this.readLive('lmc', () => service.loadFolder(folderId)) }) }
        catch { issue = '文件夹未能更新，保留先前可用结果。' }
        state = service.getState()
      }
      const folder = state.modules[course.id]?.folders[folderId]
      if (!this.usable(folder?.fetchedAt)) return this.unavailable(source, state.phase, issue || folder?.issue || '文件夹尚未读取。')
      return this.result(source, state.phase, folder.fetchedAt, folder.issue || issue, {
        courseId: course.id, folderId, files: folder.files.map(({ id, ...file }) => ({ fileId: id, ...file }))
      })
    })
  }

  getLmcGrades(input: { courseId: string; activityId?: string; refresh?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const source = 'Learning Mall Core Grades', service = this.sources.lmc
      if (!service) return this.unavailable(source, 'idle', 'Learning Mall Core 尚未启用。')
      let state = service.getState()
      const course = state.courses.find(item => item.id === input.courseId)
      if (!course || !this.usable(state.coursesAt)) return this.unavailable(source, state.phase, '请先读取 LMC 课程列表并选择返回的 courseId。', 'course_not_found')
      const { activityId, refresh } = input
      let issue: string | null = null
      if (!activityId) {
        if (refresh || !this.usable(state.courseGrades[course.id]?.fetchedAt)) {
          try { await this.readLive('lmc', () => service.loadCourseGrades(course.id)) }
          catch { issue = '未能刷新课程成绩。' }
          state = service.getState()
        }
        const report = state.courseGrades[course.id]
        if (!report?.data || !this.usable(report.fetchedAt)) return state.phase === 'connected'
          ? this.unavailable(source, state.phase, report?.issue || issue || '课程成绩暂不可读。')
          : this.loginNeeded(source, state.phase, '请在桌面应用连接 Learning Mall Core。')
        return this.result(source, state.phase, report.fetchedAt, report.issue || issue, { courseId: course.id, title: redactedText(course.title), rows: report.data.rows.map(lmcGradeRow), columns: report.data.columns.map(column => ({...column, label: gradeHeading(column)})) })
      }
      if (!activityId.startsWith('activity:' + course.id + ':')) {
        return this.unavailable(source, state.phase, '活动不属于该课程。', 'activity_not_found')
      }
      if (!this.usable(state.modules[course.id]?.fetchedAt)) {
        const contents = await this.getModuleContents({ courseId: course.id })
        if (!contents.ok) return contents
        state = service.getState()
      }
      const activity = state.modules[course.id]?.activities.find(item => item.id === activityId)
      if (!activity) return this.unavailable(source, state.phase, '未找到该课程的活动。', 'activity_not_found')
      const hasSubmissionPage = LMC_SUBMISSION_TYPES.some(type => type === activity.type)
      const readEvidence = () => hasSubmissionPage ? state.activityResults[activityId] : state.courseGrades[course.id]
      if (refresh || !this.usable(readEvidence()?.fetchedAt)) {
        try { await this.readLive('lmc', () => service.loadActivityResult(activityId, refresh)) }
        catch { issue = '未能刷新活动成绩或提交状态。' }
        state = service.getState()
      }
      const evidence = readEvidence()
      const stamp = evidence?.fetchedAt
      if (!this.usable(stamp)) return state.phase === 'connected'
        ? this.unavailable(source, state.phase, evidence?.issue || issue || '活动成绩暂不可读。')
        : this.loginNeeded(source, state.phase, '请在桌面应用连接 Learning Mall Core。')
      const details = hasSubmissionPage ? state.activityResults[activityId]?.data : null
      const grades = hasSubmissionPage ? [] : state.courseGrades[course.id]?.data?.rows.filter(row => row.activityId === activityId) ?? []
      const grade = hasSubmissionPage ? details?.grade ?? null : grades.find(row => row.values.grade != null)?.values.grade ?? null
      const gradeSource = grade === null ? null : !hasSubmissionPage ? 'course_grades' : activity.type === 'quiz' ? 'activity_page' : 'submission_page'
      return this.result(source, state.phase, stamp, evidence?.issue || issue, {
        courseId: course.id, activityId, title: redactedText(activity.title), type: activity.type,
        submissionStatus: academicLabel(details?.submissionStatus) ?? null, gradingStatus: academicLabel(details?.gradingStatus) ?? null,
        grade, gradeSource, attempts: details?.attempts.map(row => ({ ...row, status: academicLabel(row.status) })) ?? [], assessmentGrades: details?.assessmentGrades ?? [],
        grades: grades.map(lmcGradeRow), gradeReportFetchedAt: hasSubmissionPage ? null : stamp
      })
    })
  }

  uploadLmcAssignment({ courseId, activityId, filePath, submit = false }: { courseId: string; activityId: string; filePath: string; submit?: boolean }): Promise<QueryResult> {
    return this.guarded(async () => {
      const source = 'Learning Mall Core', service = this.sources.lmc
      if (!service?.uploadAssignment) return this.unavailable(source, 'idle', 'Learning Mall Core 作业上传尚未启用。')
      if (service.getState().phase !== 'connected' && !await this.relogin?.ensureConnected('lmc')) {
        return this.loginNeeded(source, service.getState().phase, '请先在桌面应用连接 Learning Mall Core。')
      }
      const state = service.getState()
      if (submit && !state.submitEnabled) return this.unavailable(source, state.phase, '请在「账号与设置 → Agent 操作权限」开启作业提交。', 'assignment_submit_disabled')
      const assignment = state.modules[courseId]?.activities.find(activity => activity.id === activityId && activity.type === 'assign')
      if (!assignment) return this.unavailable(source, state.phase, '请先读取课程目录，并选择返回的作业 activityId。', 'assignment_not_found')
      try {
        const file = await service.uploadAssignment(activityId, filePath, submit)
        const issue = submit && file.submitted !== true ? file.nextAction : null
        return this.result(source, service.getState().phase, new Date(this.now()).toISOString(), issue, {
          courseId, activityId, ...file, nextAction: msg(file.nextAction), uploaded: true
        })
      } catch (error) {
        if (error instanceof UploadFileError) return this.unavailable(source, service.getState().phase, error.message, error.code)
        if (error instanceof LmcAssignmentDeclarationError) return this.unavailable(source, service.getState().phase, error.message, 'assignment_declaration_required')
        return this.unavailable(source, service.getState().phase, error instanceof Error ? error.message : '请到学校作业编辑页核对文件状态。', 'assignment_upload_unconfirmed')
      }
    })
  }

  downloadLmcFile(input: LmcDownloadInput): Promise<QueryResult> {
    return this.guarded(async () => {
      const source = 'Learning Mall Core Files', service = this.sources.lmc
      if (!service) return this.unavailable(source, 'idle', 'Learning Mall Core 尚未启用。')
      const state = service.getState()
      let downloadId: string | null
      if ('downloadId' in input) downloadId = input.downloadId
      else {
        if (state.phase !== 'connected' && state.phase !== 'expired') return this.loginNeeded(source, state.phase, '请先在桌面应用连接 Learning Mall Core。')
        let fileId: string
        if ('notificationId' in input) fileId = input.fileId
        else {
          const module = state.modules[input.courseId]
          if (!this.usable(state.coursesAt) || !state.courses.some(course => course.id === input.courseId) || !this.usable(module?.fetchedAt)) {
            return this.unavailable(source, state.phase, '请先读取该课程目录。', 'course_not_found')
          }
          const resources = module.activities.filter(item => item.downloadable)
          const folders = Object.values(module.folders).filter(folder => this.usable(folder.fetchedAt))
          let matches: string[]
          if ('fileId' in input) {
            matches = [...resources, ...folders.flatMap(folder => folder.files)].filter(item => item.id === input.fileId).map(item => item.id)
          } else if (input.folderId) {
            const folder = module.folders[input.folderId]
            const { fileName, path } = input
            matches = this.usable(folder?.fetchedAt)
              ? folder.files.filter(file => file.name === fileName && (!path || file.path === path)).map(file => file.id)
              : []
          } else {
            matches = resources.filter(item => item.title === input.fileName && (!input.path || item.section === input.path)).map(item => item.id)
          }
          if (matches.length !== 1) return this.unavailable(source, state.phase, '请打开课程目录或文件夹，使用返回的 fileId 唯一定位文件。', matches.length ? 'ambiguous_file' : 'file_not_found')
          fileId = matches[0]
        }
        if (state.phase !== 'connected' && !await this.relogin?.ensureConnected('lmc')) return this.loginNeeded(source, this.phase('lmc'), '请先在桌面应用连接 Learning Mall Core。')
        try { downloadId = await service.startDownload(fileId, input.savePath, 'notificationId' in input ? input.notificationId : undefined) }
        catch (error) {
          const phase = service.getState().phase
          if (error instanceof LmcSavePathError) return this.unavailable(source, phase, error.message, error.code)
          return this.unavailable(source, phase, '未能开始下载，请检查 LMC 连接、文件入口和桌面应用的下载状态。', 'download_failed')
        }
        if (!downloadId) return this.unavailable(source, service.getState().phase, '下载在开始前已取消。', 'cancelled')
      }
      const download = service.getState().downloads.find(item => item.id === downloadId)
      if (!download) return this.unavailable(source, state.phase, '未找到该下载记录。', 'download_not_found')
      const pending = download.phase === 'preparing' || download.phase === 'downloading'
      return {
        ...this.result(source, 'connected', new Date(this.now()).toISOString(), download.phase === 'completed' ? null : download.message,
          { downloadId, name: download.name, status: download.phase, received: download.received, total: download.total,
            downloaded: pending ? null : download.phase === 'completed' },
          pending || download.phase === 'completed' ? null : download.phase),
        complete: !pending, stale: false
      }
    })
  }
}
