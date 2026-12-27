import { calendarFixture } from './fixtures/calendar.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { it } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { CampusQueries, type CampusSources } from '../src/mcp/campus-queries.ts'
import { createCampusMcp, MCP_TOOL_NAMES, startCampusMcp } from '../src/mcp/server.ts'
import { initialState } from '../src/shared/ams.ts'
import { initialEbridgeState } from '../src/shared/ebridge.ts'
import { initialLibraryState } from '../src/shared/library.ts'
import { initialLmcState, LmcAssignmentDeclarationError } from '../src/shared/lmc.ts'
import { McpService } from '../src/main/mcp-service.ts'
import { AgentBookings } from '../src/main/agent-bookings.ts'
import { AutoRelogin } from '../src/services/auto-relogin.ts'
import { defaultAutoRelogin } from '../src/shared/auto-relogin.ts'
import { LibraryError } from '../src/providers/library.ts'
import { MailError } from '../src/providers/outlook-mail.ts'
import { initialMailState } from '../src/shared/mail.ts'

const now = Date.parse('2026-11-17T02:00:00Z')
const stamp = new Date(now).toISOString()
function fixture() {
  const ams = initialState(), ebridge = initialEbridgeState(), library = initialLibraryState()
  const lmc = initialLmcState()
  ams.phase = 'connected'
  ams.moduleSnapshot = { term: { academicYear: '2026/27', semester: 'SEM1' }, fetchedAt: stamp, sourceUrl: 'https://school.invalid/?session=PRIVATE', overallAttendanceRate: 75, modules: [
    { code: 'DEMO101', title: 'Example', attendanceRate: 0, sourceAttendanceRate: 0, classHours: 4, attendedHours: 0, absentHours: 4, authorizedAbsenceHours: 0 },
    { code: 'DEMO102', title: 'No statistics', attendanceRate: null, sourceAttendanceRate: 0, classHours: null, attendedHours: null, absentHours: null, authorizedAbsenceHours: null }
  ] }
  ebridge.phase = 'connected'; ebridge.timetableAt = stamp; ebridge.examsAt = stamp
  ebridge.calendar = calendarFixture()
  ebridge.timetableTerm = { year: '2026/27', semester: 1 }
  ebridge.timetable = [
    { id: 'demo', code: 'DEMO101', title: 'Example', date: 'TUE', time: '09:00 - 10:50', room: 'DEMO-ROOM', type: 'Lecture', staff: '', weeks: '1-13', group: 'D1/1' },
    { id: 'demo-next', code: 'DEMO102', title: 'Next example', date: 'WED', time: '10:00 - 10:50', room: 'NEXT-ROOM', type: 'Tutorial', staff: '', weeks: '1-13', group: 'D2/1' }
  ]
  ebridge.exams = [{ id: 'exam', code: 'DEMO101', title: 'Example', date: '10/01/2027', dateKey: '2027-01-10', day: 'Sunday', admissionTime: '08:45', startTime: '09:00', duration: '2 hours', room: 'DEMO-HALL', seat: 'A01', area: 'A', entrance: 'East' }]
  let attendanceLoads = 0, amsRefreshes = 0, ebridgeRefreshes = 0
  const bookingDraftId = '59196f3a-5fd6-428d-8c6f-84f7dbbd0818'
  let submissions = 0
  const agentBookings = new AgentBookings({
    async prepareBooking(selection) {
      return { ...selection, id: bookingDraftId, seat: 'DEMO-01', floor: '3F', notice: '', requiresNotice: false, captchaMode: '0', expiresAt: stamp }
    },
    async submitBooking() { submissions++; return { ok: true, message: '预约成功。' } },
    discardBooking() {}
  }, request => { library.agentBooking = request })
  const folderId = 'activity:1:folder:2', fileId = 'file:demo'
  const downloadId = '1d78f884-2270-40da-9022-3370189bc82e'
  const sources: CampusSources = {
    ams: {
      getState: () => structuredClone(ams),
      refresh: async () => { amsRefreshes++ },
      async loadScheduleAttendance(date) {
        attendanceLoads++
        await new Promise(resolve => setTimeout(resolve, 5))
        ams.scheduleAttendance[date] = { date, term: { academicYear: '2026/27', semester: 'SEM1' }, moduleCodes: ['DEMO101', 'DEMO102'], records: [{ id: 'record', moduleCode: 'DEMO101', date, time: '09:00-11:00', teachingGroup: 'Lecture', attendance: 'present', statusName: 'Present', signTime: `${date} 08:55:00` }], fetchedAt: stamp, loading: false, issue: null }
      }
    },
    ebridge: { getState: () => structuredClone(ebridge), refresh: async () => { ebridgeRefreshes++ }, async loadGrades() {
      const current = { id: 'grade', code: 'DEMO101', title: 'Example', year: '2026/27', period: 'SEM1', credits: '5', moduleType: '', mark: '0', grade: 'F', attempt: '1', components: [{ title: 'Exam', type: 'Exam', weight: '100', mark: '0' }] }
      ebridge.grades.records = [current, { ...current, code: 'DEMO102', year: '2025/26' }]
      ebridge.grades.components = [{ ...current, period: '', mark: null, grade: null }]
      ebridge.grades.recordsAt = ebridge.grades.componentsAt = stamp
    } },
    library: {
      getState: () => structuredClone(library), agentBookings,
      async checkBookingPermission() {
        if (library.bookingSuspension) throw new LibraryError('booking-suspended', '学校已暂停座位预约。')
      },
      async refresh() {
        library.phase = 'ready'; library.fetchedAt = stamp
        library.floors = [{ key: 'demo', optionKey: 'demo', campus: 'SIP Campus', name: '3F', id: 3, free: 1, total: 2 }]
      },
      async readSeats(query) {
        const seat = { id: 31, floorId: query.floorId, name: 'DEMO-01', available: true, onlyView: false, open: [], occupied: [], minMinutes: null, maxMinutes: null }
        return { query, fetchedAt: stamp, seats: [seat] }
      },
      async getReservations(date) {
        return [{ id: 'demo', seat: 'DEMO-01', begin: `${date} 15:00`, end: `${date} 16:00`, status: 'Confirmed' }]
      }
    },
    lmc: {
      getState: () => structuredClone(lmc),
      async refresh() { lmc.coursesAt = stamp; lmc.coursesComplete = true; lmc.courses = [{ id: '1', title: 'Demo', shortName: 'DEMO101' }] },
      async loadCourse(id) {
        lmc.modules[id] = { courseId: id, activities: [
          { id: folderId, title: 'Readings', section: 'Week 1', type: 'folder', fileType: '', downloadable: false },
          { id: 'activity:1:assign:3', title: 'Example assignment', section: 'Week 1', type: 'assign', fileType: '', downloadable: false, assignmentDates: { opens: null, due: '16 November 2026, 11:55 PM' } }
        ], folders: {}, fetchedAt: stamp, loading: false, issue: null }
      },
      async loadCourseGrades(id) {
        lmc.courseGrades[id] = {
          fetchedAt: stamp, issue: null, loading: false,
          data: {
            columns: [{ key: 'grade', label: 'Grade' }],
            rows: [
              { title: 'Example assignment', kind: 'item', activityId: 'activity:1:assign:3', values: { grade: '0' } },
              { title: 'Course total', kind: 'total', activityId: null, values: { grade: null } }
            ]
          }
        }
      },
      async loadActivityResult(id) {
        lmc.activityResults[id] = {
          fetchedAt: stamp, issue: null, loading: false,
          data: { submissionStatus: 'Submitted for grading', gradingStatus: 'Graded', grade: null, attempts: [] }
        }
      },
      async loadFolder(id) {
        lmc.modules['1'].folders[id] = { files: [{ id: fileId, name: 'Example.pdf', path: 'Reading/Example.pdf', extension: 'pdf' }], fetchedAt: stamp, loading: false, issue: null }
      },
      async readNotificationRange() {
        const notice = { id: '1', title: 'Notice', body: 'Course notice', createdAt: stamp, read: false, hasSource: true, source: 'mod_forum' }
        return { notifications: [notice, { ...notice, id: '2', title: 'New sign in to your Learning Mall Core account' }, { ...notice, id: '3', createdAt: '2026-11-16T15:59:00.000Z' }], fetchedAt: stamp, complete: true, issue: null }
      },
      async startDownload() {
        lmc.downloads = [{ id: downloadId, name: 'Example.pdf', phase: 'downloading', message: '请选择保存位置。', received: 0, total: 100 }]
        return downloadId
      }
    }
  }
  return { ams, ebridge, library, lmc, folderId, fileId, downloadId, sources, queries: new CampusQueries(sources, () => now), counts: () => ({ attendanceLoads, amsRefreshes, ebridgeRefreshes }), submissions: () => submissions }
}

it('automatic re-login follows each service setting and leaves cached and public queries alone', async () => {
  const f = fixture()
  const settings = { ...defaultAutoRelogin, ams: true, ebridge: true, lmc: true }
  const attempts = { ams: 0, ebridge: 0, library: 0, lmc: 0 }
  f.ams.phase = f.ebridge.phase = f.lmc.phase = f.library.booking.phase = 'expired'
  const relogin = new AutoRelogin({
    ams: { phase: () => f.ams.phase, async connect() { attempts.ams++; f.ams.phase = 'connected' } },
    ebridge: { phase: () => f.ebridge.phase, async connect() { attempts.ebridge++; f.ebridge.phase = 'connected' } },
    lmc: { phase: () => f.lmc.phase, async connect() { attempts.lmc++; f.lmc.phase = 'connected' } },
    library: { phase: () => f.library.booking.phase, async connect() {
      attempts.library++
      f.library.booking.phase = 'authenticating'
      await new Promise(resolve => setTimeout(resolve, 5))
      f.library.booking.phase = 'connected'
    } }
  }, service => settings[service])
  const queries = new CampusQueries(f.sources, () => now, relogin)
  assert.equal((await queries.getTimetable({})).stale, true)
  assert.equal((await queries.getAttendanceSummary({})).stale, true)
  assert.equal((await queries.getLibraryOverview({ refresh: true })).ok, true)
  assert.equal((await queries.getLibraryReservations({})).code, 'not_connected')
  assert.deepEqual(attempts, { ams: 0, ebridge: 0, library: 0, lmc: 0 })
  assert.equal((await queries.getLmcNotification({})).complete, true)
  assert.equal((await queries.getTimetable({ refresh: true })).stale, false)
  assert.equal((await queries.getAttendanceSummary({ refresh: true })).stale, false)
  settings.library = true
  const [seats, records] = await Promise.all([queries.getLibrarySeats({ floorId: 3 }), queries.getLibraryReservations({})])
  assert.equal(seats.complete, true)
  assert.equal(records.complete, true)
  assert.deepEqual(attempts, { ams: 1, ebridge: 1, library: 1, lmc: 1 })
})

it('automatic re-login retries an expired live read once and stops at school verification', async () => {
  const f = fixture()
  f.lmc.phase = f.library.booking.phase = 'connected'
  let lmcReads = 0, lmcLogins = 0, libraryLogins = 0
  const readNotifications = f.sources.lmc!.readNotificationRange
  f.sources.lmc!.readNotificationRange = async since => {
    if (++lmcReads === 1) {
      f.lmc.phase = 'expired'
      return { notifications: [], fetchedAt: null, complete: false, issue: 'Session expired' }
    }
    return readNotifications(since)
  }
  f.sources.library.getReservations = async () => {
    f.library.booking.phase = 'expired'
    throw new LibraryError('auth', 'Session expired')
  }
  const relogin = new AutoRelogin({
    ams: { phase: () => f.ams.phase, async connect() {} },
    ebridge: { phase: () => f.ebridge.phase, async connect() {} },
    lmc: { phase: () => f.lmc.phase, async connect() { lmcLogins++; f.lmc.phase = 'connected' } },
    library: { phase: () => f.library.booking.phase, async connect() { libraryLogins++; f.library.booking.phase = 'verification-required' } }
  }, () => true)
  const queries = new CampusQueries(f.sources, () => now, relogin)
  assert.equal((await queries.getLmcNotification({})).complete, true)
  assert.equal(lmcReads, 2)
  assert.equal(lmcLogins, 1)
  for (let index = 0; index < 2; index++) {
    const response = await queries.getLibraryReservations({})
    assert.equal(response.code, 'not_connected')
    assert.match(response.message!, /学校窗口完成验证/)
  }
  assert.equal(libraryLogins, 1)
})

it('MCP reports authenticated library status separately from public floor metadata, without account details', () => {
  const f = fixture(); f.library.phase = 'ready'; f.library.fetchedAt = stamp; f.ams.phase = 'verification-required'
  const status = f.queries.getConnectionStatus().data as any
  assert.equal(status.library.connected, false)
  assert.equal(status.library.needsLogin, true)
  assert.equal(status.ams.needsVerification, true)
  assert.equal(status.ams.needsLogin, true)
  f.ams.phase = 'error'
  assert.equal((f.queries.getConnectionStatus().data as any).ams.needsLogin, null)
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE|password|username|Token/)
})

it('MCP includes LMC connection freshness without exposing course or notification content', () => {
  const f = fixture(), lmc = initialLmcState()
  lmc.phase = 'connected'; lmc.coursesAt = stamp; lmc.notificationsAt = stamp
  lmc.courses = [{ id: '1', title: 'PRIVATE-COURSE', shortName: 'PRIVATE' }]
  f.sources.lmc = { ...f.sources.lmc!, getState: () => structuredClone(lmc) }
  const status = f.queries.getConnectionStatus().data as any
  assert.equal(status.lmc.connected, true)
  assert.equal(status.lmc.needsLogin, false)
  assert.equal(status.lmc.coursesAt, stamp)
  assert.equal(status.lmc.notificationsAt, stamp)
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE/)
  lmc.phase = 'expired'
  assert.equal((f.queries.getConnectionStatus().data as any).lmc.needsLogin, true)
})

it('MCP selects exact timetable dates and rooms, and rejects invalid or unconfigured dates', async () => {
  const f = fixture()
  const today = await f.queries.getTimetable({ date: '2026-11-17' })
  assert.equal(today.complete, true)
  assert.equal((today.data as any).courses[0].room, 'DEMO-ROOM')
  assert.equal((await f.queries.getTimetable({ date: 'tomorrow' })).data!.date, '2026-11-18')
  assert.equal((await f.queries.getTimetable({ date: '2026-02-30' })).code, 'invalid_date')
  assert.equal((await f.queries.getTimetable({ date: '' })).code, 'invalid_date')
  assert.equal((await f.queries.getTimetable({ date: '2027-11-17' })).code, 'calendar_unavailable')
})

it('MCP distinguishes an unread source, a valid empty result, and a failed refresh with cached data', async () => {
  const f = fixture()
  f.ebridge.examsAt = null
  assert.equal((await f.queries.getExams({})).ok, false)
  f.ebridge.examsAt = stamp; f.ebridge.exams = []
  const empty = await f.queries.getExams({})
  assert.equal(empty.ok, true); assert.equal(empty.complete, true); assert.deepEqual(empty.data!.exams, [])
  f.ebridge.issues.exams = '读取失败 https://school.invalid/?session=PRIVATE'
  const stale = await f.queries.getExams({})
  assert.equal(stale.stale, true); assert.equal(stale.complete, false); assert.doesNotMatch(JSON.stringify(stale), /PRIVATE/)
})

it('MCP preserves exam admission/start times, seats, and null versus zero attendance rates', async () => {
  const f = fixture()
  const exams = await f.queries.getExams({ date: '2027-01-10' })
  assert.deepEqual((exams.data as any).exams.map((exam: any) => [exam.admissionTime, exam.startTime, exam.room, exam.seat]), [['08:45', '09:00', 'DEMO-HALL', 'A01']])
  const summary = await f.queries.getAttendanceSummary({})
  assert.equal(summary.data!.overallAttendanceRate, 75)
  assert.deepEqual((summary.data as any).courses.map((course: any) => course.attendanceRate), [0, null])
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE|sourceUrl/)
})

it('MCP preserves cached data if refreshing throws, and distinguishes a calendar closure from a read failure', async () => {
  const f = fixture()
  f.sources.ebridge.refresh = async () => { throw new Error('private transport details') }
  const failed = await f.queries.getTimetable({ refresh: true })
  assert.equal(failed.ok, true); assert.equal(failed.stale, true); assert.equal(failed.complete, false)
  assert.equal((failed.data as any).courses.length, 1)
  assert.doesNotMatch(JSON.stringify(failed), /private transport/)
  const closure = await f.queries.getTimetable({ date: '2026-09-25' })
  assert.equal(closure.ok, true); assert.equal(closure.complete, true)
  assert.deepEqual(closure.data!.courses, [])
})

it('MCP reads Module Detail once for concurrent requests and matches the ten-minute timetable difference', async () => {
  const f = fixture()
  const [a, b] = await Promise.all([f.queries.getAttendanceRecords({}), f.queries.getAttendanceRecords({ date: 'today' })])
  assert.equal(f.counts().attendanceLoads, 1)
  assert.deepEqual(a, b)
  assert.equal(a.complete, true)
  assert.equal((a.data as any).records[0].attendance, 'present')
  assert.equal((a.data as any).records[0].signTime, '2026-11-17 08:55:00')
  assert.equal((a.data as any).records[0].room, 'DEMO-ROOM')
})

it('MCP restricts records to three Beijing dates and never treats an unmatched or missing record as absent', async () => {
  const f = fixture()
  assert.equal((await f.queries.getAttendanceRecords({ date: '2026-11-15' })).code, 'unsupported_date')
  assert.equal(f.counts().attendanceLoads, 0)
  const tomorrow = await f.queries.getAttendanceRecords({ date: 'tomorrow' })
  assert.equal((tomorrow.data as any).records[0].attendance, 'unmatched')
  assert.equal((tomorrow.data as any).records[0].signTime, null)
  assert.equal(tomorrow.complete, false)
  f.ams.phase = 'expired'; f.ams.scheduleAttendance = {}
  const missing = await f.queries.getAttendanceRecords({})
  assert.equal(missing.ok, false)
  assert.equal((missing.data as any).records[0].attendance, 'unavailable')
})

it('MCP uses a newer dashboard attendance result when the schedule has an older copy', async () => {
  const f = fixture()
  await f.queries.getAttendanceRecords({})
  const existing = f.ams.scheduleAttendance['2026-11-17']
  f.ams.moduleAttendance = structuredClone(existing)
  existing.fetchedAt = new Date(now - 60_000).toISOString()
  existing.records[0].attendance = 'unmarked'
  const result = await f.queries.getAttendanceRecords({})
  assert.equal(result.fetchedAt, stamp)
  assert.equal((result.data as any).records[0].attendance, 'present')
  assert.equal(f.counts().attendanceLoads, 1)
})

it('MCP keeps old records marked stale during source failures and does not start a new login on refresh', async () => {
  const f = fixture()
  await f.queries.getAttendanceRecords({})
  f.ams.phase = 'expired'
  const cached = await f.queries.getAttendanceRecords({ refresh: true })
  assert.equal(cached.stale, true); assert.equal(cached.complete, false)
  assert.equal((cached.data as any).records[0].attendance, 'present')
  assert.equal(f.counts().amsRefreshes, 0)
})

it('MCP discards in-flight and cached results after an account change', async () => {
  const f = fixture()
  const pending = f.queries.getAttendanceRecords({})
  f.queries.invalidate()
  assert.equal((await pending).code, 'account_changed')
  assert.equal((await f.queries.getAttendanceSummary({})).ok, false)
  const later = new CampusQueries(f.sources, () => now + 1)
  later.invalidate()
  assert.equal((await later.getAttendanceSummary({})).ok, false)
})

it('MCP credential edits cancel in-flight work while preserving the active account cache', async () => {
  const f = fixture()
  f.queries.cancelPending()
  assert.equal((await f.queries.getAttendanceSummary({})).ok, true)
})

it('MCP resolves today by Beijing time at a UTC day boundary', async () => {
  const f = fixture()
  const queries = new CampusQueries(f.sources, () => Date.parse('2026-11-16T17:00:00Z'))
  assert.equal((await queries.getTimetable({})).data!.date, '2026-11-17')
})

async function connect(url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'xjtlu-test', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  return client
}
function post(url: string, headers: Record<string, string>, body = '{}'): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', chunk => { text += chunk }); res.on('end', () => {
        const events = res.headers['content-type']?.startsWith('text/event-stream') ? text.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5).trim())) : null
        resolve({ status: res.statusCode!, body: events ? events.reverse().find(message => 'result' in message || 'error' in message) ?? null : text ? JSON.parse(text) : null })
      })
    })
    req.on('error', reject); req.end(body)
  })
}

it('a running MCP endpoint follows language changes for tool discovery, validation and results', async t => {
  const f = fixture()
  const token = 'b'.repeat(64)
  const server = await startCampusMcp(f.queries, token, '1.0.0', 0)
  t.after(async () => { setLanguage('zh-CN'); await server.close() })
  const client = await connect(server.url, token)
  t.after(() => client.close())
  const han = /\p{Script=Han}/u
  assert.match(client.getInstructions()!, han)
  assert.match((await client.listTools()).tools[0].description!, han)
  setLanguage('en')
  const english = await connect(server.url, token)
  t.after(() => english.close())
  assert.match(english.getInstructions()!, /Asia\/Shanghai/)
  assert.doesNotMatch(english.getInstructions()!, han)
  const tools = (await client.listTools()).tools
  assert.deepEqual(tools.map(tool => tool.name), [...MCP_TOOL_NAMES])
  for (const tool of tools) assert.doesNotMatch(JSON.stringify(tool), han, tool.name)
  const call = async (name: typeof MCP_TOOL_NAMES[number], args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args })
    assert.doesNotMatch(JSON.stringify(result), han, name)
    return result.structuredContent as { message: string | null; data: Record<string, any> } | undefined
  }
  f.ebridge.calendar.issue = '校历更新失败，正在使用上次从官网读取的校历。'
  const status = await call('get_connection_status')
  assert.equal(status?.data.academicCalendar.examWeek, false)
  assert.match(status?.data.academicCalendar.message, /last copy/)
  assert.equal((await call('get_timetable', {date:'2026-12-28'}))?.data.examWeek, true)
  assert.equal((await call('get_exams', {date:'2027-01-01'}))?.data.examWeek, true)
  assert.equal((await call('get_attendance_records'))?.data.records[0].attendanceLabel, 'Present')
  f.library.booking.phase = 'connected'
  f.sources.library.getReservations = async () => [{id:'1',seat:'3F-02',begin:'10:00',end:'12:00',status:'已签到、暂离'}]
  assert.equal((await call('get_library_reservations'))?.data.reservations[0].status, 'Checked in, On a break')
  f.lmc.phase = 'connected'
  await f.sources.lmc!.refresh()
  await f.sources.lmc!.loadCourseGrades('1')
  f.lmc.courseGrades['1'].data!.columns[0].label = '成绩'
  assert.equal((await call('get_lmc_grades', {courseId:'1'}))?.data.columns[0].label, 'Grade')
  await f.sources.lmc!.loadCourse('1')
  const activityId = 'activity:1:assign:3'
  await f.sources.lmc!.loadActivityResult(activityId)
  f.lmc.activityResults[activityId].data!.submissionStatus = '已提交待评分'
  assert.equal((await call('get_lmc_grades', {courseId:'1',activityId}))?.data.submissionStatus, 'Submitted for grading')
  f.sources.mail = {
    getState: () => ({ ...initialMailState, phase:'connected', message:'已连接' }),
    async list() { return {} }, async get() { return {subject:'原始主题',body:'保留邮件内容'} },
    async send() { assert.fail('Mail must stay disabled') }
  }
  const permission = await call('send_email',{to:['recipient@example.invalid'],subject:'Test',body:'Test'})
  assert.match(permission!.message!, /Agent permissions/i)
  const mail = await client.callTool({name:'get_email_information',arguments:{id:'demo'}})
  assert.match(JSON.stringify(mail.structuredContent), /原始主题/)
  assert.match(JSON.stringify(mail.structuredContent), /保留邮件内容/)
  for (const name of ['reserve_library_seat','upload_lmc_assignment','send_email','get_email_information'] as const) {
    const invalid = await english.callTool({ name, arguments: {} })
    assert.equal(invalid.isError, true)
    assert.doesNotMatch(JSON.stringify(invalid), han, name)
  }
  f.ebridge.phase = 'verification-required'
  assert.match((await call('get_connection_status'))?.data.ebridge.action, /verification/i)
  f.ebridge.examsAt = null
  assert.match((await call('get_exams'))!.message!, /eBridge/)
  f.ebridge.phase = 'connected'
  f.ebridge.timetable[0].title = '高等数学'
  assert.match(JSON.stringify(await client.callTool({ name: 'get_timetable', arguments: {} })), /高等数学/)
  setLanguage('zh-CN')
  assert.match((await english.listTools()).tools[0].description!, han)
})

it('LMC grades tool keeps the course report separate from a submission grade', async t => {
  const f = fixture()
  f.lmc.phase = 'connected'
  await f.sources.lmc!.refresh()
  const server = createCampusMcp(f.queries, '1.0.0')
  const client = new Client({ name: 'lmc-grades-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  t.after(async () => { await client.close(); await server.close() })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  const tool = (await client.listTools()).tools.find(item => item.name === 'get_lmc_grades')
  assert.equal(tool?.annotations?.readOnlyHint, true)
  const call = async (args: Record<string, string>) => {
    const result = await client.callTool({ name: 'get_lmc_grades', arguments: args })
    assert.equal(result.isError, false)
    return (result.structuredContent as { data: Record<string, any> }).data
  }
  const activityId = 'activity:1:assign:3'
  const submission = await call({ courseId: '1', activityId })
  assert.equal(submission.submissionStatus, 'Submitted for grading')
  assert.equal(submission.grade, null)
  assert.equal(f.lmc.courseGrades['1'], undefined)
  const report = await call({ courseId: '1' })
  assert.equal(report.rows[0].values.grade, '0')
  assert.equal(report.rows[1].values.grade, null)
  const result = await call({ courseId: '1', activityId })
  assert.equal(result.grade, null)
  assert.equal(result.gradeSource, null)
  assert.deepEqual(result.grades, [])
  f.lmc.activityResults[activityId].data!.grade = '0 / 100'
  const graded = await call({ courseId: '1', activityId })
  assert.equal(graded.grade, '0 / 100')
  assert.equal(graded.gradeSource, 'submission_page')
  const wrongActivity = await client.callTool({ name: 'get_lmc_grades', arguments: { courseId: '1', activityId: 'activity:2:assign:3' } })
  assert.equal(wrongActivity.isError, true)
})

it('authenticates and calls all workbook tools through the official client', async t => {
  const f = fixture(), token = 'a'.repeat(64)
  const savePath = 'C:/Downloads/Example.pdf'
  let loginAttempts = 0
  const queries = new CampusQueries(f.sources, () => now, undefined, {
    ebridge: async () => { loginAttempts++; f.ebridge.phase = 'authenticating' }
  })
  let sendEnabled = false
  let sentCount = 0
  let finishMail!: () => void
  const receipt = new Promise<void>(resolve => { finishMail = resolve })
  f.sources.mail = {
    getState: () => ({ ...initialMailState, phase: 'connected', message: 'Demo connected', sendEnabled }),
    async list(input) { assert.equal(input.folder, 'inbox'); return { messages: [{ id: 'demo-id', subject: 'Demo' }], nextOffset: null } },
    async get(input) { assert.deepEqual(input, { name: 'Demo' }); return { id: 'demo-id', body: 'Demo body' } },
    async send(input) {
      if (!sendEnabled) throw new MailError('send_disabled', 'Sending is disabled')
      assert.deepEqual(input, { to: ['to@example.com'], cc: ['cc@example.com'], bcc: ['bcc@example.com'], subject: 'Demo', body: 'Demo body', attachmentPaths: [savePath] })
      sentCount++
      await receipt
    }
  }
  f.library.booking.phase = f.lmc.phase = 'connected'
  f.ebridge.coursesAt = stamp
  f.ebridge.courses = [
    { code: 'DEMO101', title: 'Current', year: '2026/27', semester: 'SEM1', credits: '5', status: '' },
    { code: 'DEMO102', title: 'Previous', year: '2025/26', semester: 'SEM1', credits: '5', status: '' }
  ]
  t.after(() => (f.sources.library.agentBookings as AgentBookings).reset())
  const server = await startCampusMcp(queries, token, '1.0.0', 0)
  t.after(() => server.close())
  const client = await connect(server.url, token)
  t.after(() => client.close())
  const tools = await client.listTools()
  assert.deepEqual(tools.tools.map(tool => tool.name), [...MCP_TOOL_NAMES])
  assert.equal(tools.tools.length, 23)
  assert.deepEqual(tools.tools.filter(tool => !tool.annotations?.readOnlyHint).map(tool => tool.name), ['reconnect_source', 'reserve_library_seat', 'operate_library_reservation', 'download_lmc_file', 'upload_lmc_assignment', 'send_email'])
  async function call(name: typeof MCP_TOOL_NAMES[number], args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args })
    assert.equal(result.isError, false, name)
    assert.equal((result.structuredContent as Record<string, unknown>)?.ok, true)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|password|sourceUrl/)
    return result.structuredContent as { complete: boolean; data: Record<string, any> }
  }
  for (const name of ['get_connection_status', 'get_timetable', 'get_exams', 'get_attendance_summary', 'get_attendance_records'] as const) await call(name)
  f.ebridge.phase = 'manual-login-required'
  const reconnect = await call('reconnect_source', { source: 'ebridge' })
  assert.equal(reconnect.complete, false)
  assert.deepEqual(reconnect.data, { phase: 'authenticating', connected: false, started: true })
  assert.equal((await call('reconnect_source', { source: 'ebridge' })).data.started, false)
  f.ebridge.phase = 'verification-required'
  const verification = await client.callTool({ name: 'reconnect_source', arguments: { source: 'ebridge' } })
  assert.equal(verification.isError, true)
  assert.match(String((verification.structuredContent as { message?: string } | undefined)?.message), /学校窗口完成验证/)
  f.ebridge.phase = 'connected'
  assert.equal((await call('reconnect_source', { source: 'ebridge' })).data.started, false)
  assert.equal(loginAttempts, 1)
  assert.equal((await call('get_modules')).data.modules.length, 1)
  assert.equal((await call('get_grades')).data.componentMarks[0].components[0].mark, '0')
  assert.equal((await call('get_grades', { scope: 'all' })).data.records.length, 2)
  assert.equal((await call('refresh_source', { source: 'lmc' })).data.timestamps.courses, stamp)
  assert.equal((await call('get_library_overview')).data.floors[0].free, 1)
  const seats = await call('get_library_seats', { floorId: 3 })
  assert.equal(seats.data.seats[0].seatNumber, 'DEMO-01')
  assert.equal(f.library.search, null)
  f.library.bookingSuspension = { startDate: '2026-11-15', endDate: '2026-11-17' }
  const connection = await call('get_connection_status')
  assert.equal(connection.data.library.connected, true)
  assert.deepEqual(connection.data.library.bookingSuspension, f.library.bookingSuspension)
  assert.equal((await call('get_library_seats', { floorId: 3 })).data.seats.length, 1)
  assert.equal((await call('get_library_reservations')).data.reservations.length, 1)
  const blockedBooking = await client.callTool({ name: 'reserve_library_seat', arguments: { floorId: 3, seatNumber: 'DEMO-01' } })
  assert.equal(blockedBooking.isError, true)
  assert.equal((blockedBooking.structuredContent as Record<string, unknown>).code, 'booking_suspended')
  assert.equal(f.library.agentBooking, undefined)
  f.library.bookingSuspension = null
  const pending = await call('reserve_library_seat', { floorId: 3, seatNumber: 'DEMO-01' })
  assert.equal(pending.complete, false)
  assert.equal(pending.data.booked, null)
  assert.equal(f.submissions(), 0)
  const booking = f.sources.library.agentBookings as AgentBookings
  const draft = await booking.review(pending.data.requestId)
  assert.equal(f.submissions(), 0)
  await booking.submit(pending.data.requestId, draft.id, true, '')
  assert.equal((await call('reserve_library_seat', { requestId: pending.data.requestId })).data.booked, true)
  assert.equal(f.submissions(), 1)
  assert.equal((await call('get_library_reservations')).data.reservations[0].seat, 'DEMO-01')
  f.sources.library.operateReservation = async (operation, date) => {
    assert.equal(operation.id, 'demo-reservation')
    assert.equal(date, '2026-11-17')
    return operation.action === 'temporary_leave' ? { ok:true, message:'Fixture accepted' } : { ok:false, uncertain:true, message:'Fixture unconfirmed' }
  }
  assert.equal((await call('operate_library_reservation', { reservationId:'demo-reservation', action:'temporary_leave' })).data.performed, true)
  const unconfirmed = await client.callTool({ name:'operate_library_reservation', arguments:{ reservationId:'demo-reservation', action:'check_out' } })
  assert.equal(unconfirmed.isError,true)
  assert.equal((unconfirmed.structuredContent as any)?.data?.performed,null)
  const notices = await call('get_lmc_notification', { from: '2026-11-17', to: '2026-11-17' })
  assert.equal(notices.data.hiddenSignInCount, 1)
  assert.equal(notices.data.notifications.length, 1)
  assert.equal((await call('list_lmc_modules')).data.courses[0].courseId, '1')
  const moduleContents = await call('get_module_contents', { courseId: '1' })
  assert.equal(moduleContents.data.activities[0].folderId, f.folderId)
  assert.deepEqual(moduleContents.data.activities[1].assignmentDates, { opens: null, due: '16 November 2026, 11:55 PM' })
  assert.equal((await call('get_module_contents', { courseId: '1', folderId: f.folderId })).data.files[0].fileId, f.fileId)
  const requests: unknown[][] = []
  const startDownload = f.sources.lmc!.startDownload
  f.sources.lmc!.startDownload = async (id, savePath, notificationId) => {
    requests.push([id, savePath, notificationId])
    return startDownload(id)
  }
  const download = await call('download_lmc_file', { courseId: '1', folderId: f.folderId, fileName: 'Example.pdf', path: 'Reading/Example.pdf' })
  assert.equal(download.complete, false)
  assert.equal(download.data.downloaded, null)
  assert.deepEqual(requests[0], [f.fileId, undefined, undefined])
  f.lmc.downloads[0].phase = 'completed'
  assert.equal((await call('download_lmc_file', { downloadId: f.downloadId })).data.downloaded, true)
  const activityId = moduleContents.data.activities[1].activityId
  const uploads: unknown[][] = []
  f.sources.lmc!.uploadAssignment = async (id, filePath, submit) => {
    uploads.push([id, filePath, submit])
    return { fileName: 'Example.pdf', bytes: 120, submitted: submit === true, nextAction: null }
  }
  const uploaded = await call('upload_lmc_assignment', { courseId: '1', activityId, filePath: savePath })
  assert.equal(uploaded.data.uploaded, true)
  assert.equal(uploaded.data.submitted, false)
  const wrongCourse = await client.callTool({ name: 'upload_lmc_assignment', arguments: { courseId: '2', activityId, filePath: savePath } })
  assert.equal((wrongCourse.structuredContent as Record<string, unknown>)?.code, 'assignment_not_found')
  const submitArgs = { courseId: '1', activityId, filePath: savePath, submit: true }
  const disabledSubmit = await client.callTool({ name: 'upload_lmc_assignment', arguments: submitArgs })
  assert.equal((disabledSubmit.structuredContent as Record<string, unknown>)?.code, 'assignment_submit_disabled')
  assert.deepEqual(uploads, [[activityId, savePath, false]])
  f.lmc.submitEnabled = true
  assert.equal((await call('get_connection_status')).data.lmc.submitEnabled, true)
  assert.equal((await call('upload_lmc_assignment', submitArgs)).data.submitted, true)
  assert.deepEqual(uploads[1], [activityId, savePath, true])
  f.sources.lmc!.uploadAssignment = async () => { throw new LmcAssignmentDeclarationError() }
  const needsDeclaration = await client.callTool({ name: 'upload_lmc_assignment', arguments: { courseId: '1', activityId, filePath: savePath } })
  assert.equal((needsDeclaration.structuredContent as Record<string, unknown>)?.code, 'assignment_declaration_required')
  assert.equal((await call('download_lmc_file', { courseId: '1', fileId: f.fileId, savePath })).data.downloadId, f.downloadId)
  assert.deepEqual(requests[1], [f.fileId, savePath, undefined])
  const notificationId = notices.data.notifications[0].id
  f.sources.lmc!.loadNotificationAttachments = async id => id === notificationId ? [{ fileId: 'attachment:demo', name: 'Notes.pdf' }] : null
  const attachments = await call('get_lmc_notification', { notificationId })
  assert.deepEqual(attachments.data.attachments, [{ fileId: 'attachment:demo', name: 'Notes.pdf' }])
  assert.equal((await call('download_lmc_file', { notificationId, fileId: 'attachment:demo', savePath })).data.downloadId, f.downloadId)
  assert.deepEqual(requests[2], ['attachment:demo', savePath, notificationId])
  assert.equal((await client.callTool({ name: 'download_lmc_file', arguments: { downloadId: f.downloadId, savePath } })).isError, true)
  assert.equal((await client.callTool({ name: 'download_lmc_file', arguments: { notificationId, courseId: '1', fileId: f.fileId } })).isError, true)
  const invalid = await client.callTool({ name: 'get_attendance_records', arguments: { date: '2026-11-14' } })
  assert.equal(invalid.isError, true)
  assert.equal((invalid.structuredContent as Record<string, unknown>)?.code, 'unsupported_date')
  const unexpected = await client.callTool({ name: 'get_timetable', arguments: { date: 123 } })
  assert.equal(unexpected.isError, true)
  const bypass = await client.callTool({ name: 'reserve_library_seat', arguments: { floorId: 3, seatId: 31, acceptedNotice: true } })
  assert.equal(bypass.isError, true)
  const unlistedFile = await client.callTool({ name: 'download_lmc_file', arguments: { courseId: '1', fileId: 'https://example.invalid/file.pdf' } })
  assert.equal((unlistedFile.structuredContent as Record<string, unknown>)?.code, 'file_not_found')
  assert.equal((await call('get_connection_status')).data.mail.sendEnabled, false)
  assert.equal((await call('get_email_list', { folder: 'inbox' })).data.messages[0].id, 'demo-id')
  assert.equal((await call('get_email_information', { name: 'Demo' })).data.body, 'Demo body')
  assert.equal((await client.callTool({ name: 'get_email_information', arguments: { name: 'Demo', id: 'demo-id' } })).isError, true)
  const outgoing = { to: ['to@example.com'], cc: ['cc@example.com'], bcc: ['bcc@example.com'], subject: 'Demo', body: 'Demo body', attachmentPaths: [savePath] }
  const disabled = await client.callTool({ name: 'send_email', arguments: outgoing })
  assert.equal((disabled.structuredContent as Record<string, unknown>)?.code, 'send_disabled')
  assert.equal(sentCount, 0)
  sendEnabled = true
  const queued = await call('send_email', outgoing)
  assert.equal(queued.complete, false)
  assert.equal(queued.data.status, 'sending')
  assert.equal(queued.data.sent, null)
  const { sendId } = queued.data
  assert.equal((await call('send_email', { sendId })).data.status, 'sending')
  const duplicate = await client.callTool({ name: 'send_email', arguments: outgoing })
  assert.equal((duplicate.structuredContent as Record<string, unknown>).code, 'mail_busy')
  assert.equal((await client.callTool({ name: 'send_email', arguments: { sendId, ...outgoing } })).isError, true)
  sendEnabled = false
  finishMail()
  assert.equal((await call('send_email', { sendId })).data.sent, true)
  assert.equal(sentCount, 1)

  sendEnabled = true
  f.sources.mail.send = async () => { throw new MailError('mail_body_unverified', 'Outlook 写信页的正文与请求不一致，邮件未发出。') }
  const stopped = await call('send_email', outgoing)
  const failure = await client.callTool({ name: 'send_email', arguments: { sendId: stopped.data.sendId } })
  const failureResult = failure.structuredContent as Record<string, unknown>
  assert.equal(failure.isError, true)
  assert.equal(failureResult.code, 'mail_body_unverified')
  assert.equal(failureResult.message, 'Outlook 写信页的正文与请求不一致，邮件未发出。')
  assert.deepEqual(failureResult.data, { sendId: stopped.data.sendId, status: 'failed', sent: false })

  f.sources.mail.send = async () => { throw new MailError('delivery_unknown', 'Outlook did not confirm') }
  const waiting = await call('send_email', outgoing)
  const unclear = await client.callTool({ name: 'send_email', arguments: { sendId: waiting.data.sendId } })
  assert.equal(unclear.isError, true)
  assert.deepEqual((unclear.structuredContent as Record<string, unknown>).data, { sendId: waiting.data.sendId, status: 'unconfirmed', sent: null })
  queries.invalidate()
  const missing = await client.callTool({ name: 'send_email', arguments: { sendId } })
  assert.equal((missing.structuredContent as Record<string, unknown>).code, 'mail_send_not_found')
})

it('MCP rejects unauthenticated, cross-origin, rebinding, oversized, and credential-in-URL requests', async t => {
  const token = 'b'.repeat(64), server = await startCampusMcp(fixture().queries, token, '1.0.0', 0)
  t.after(() => server.close())
  const auth = { Authorization: `Bearer ${token}` }
  assert.equal((await post(server.url, {})).status, 401)
  assert.equal((await post(server.url, { Authorization: `Bearer ${'c'.repeat(64)}` })).status, 401)
  assert.equal((await post(server.url, { ...auth, Origin: 'https://example.invalid' })).status, 403)
  assert.equal((await post(server.url, { ...auth, Origin: 'null' })).status, 403)
  assert.equal((await post(server.url, { ...auth, Host: 'example.invalid' })).status, 403)
  assert.equal((await post(`${server.url}?access_token=unused`, auth)).status, 404)
  assert.equal((await post(server.url, auth, JSON.stringify({ padding: 'x'.repeat(40_000) }))).status, 413)
})

it('MCP also serves a 2025-era initialize and tools/list on the same endpoint', async t => {
  const token = 'd'.repeat(64), server = await startCampusMcp(fixture().queries, token, '1.0.0', 0)
  t.after(() => server.close())
  const headers = { Authorization: `Bearer ${token}`, 'MCP-Protocol-Version': '2025-11-25' }
  const initialized = await post(server.url, headers, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'legacy-test', version: '1' } } }))
  assert.equal(initialized.status, 200); assert.equal(initialized.body.result.protocolVersion, '2025-11-25')
  const listed = await post(server.url, headers, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }))
  assert.deepEqual(listed.body.result.tools.map((tool: any) => tool.name), [...MCP_TOOL_NAMES])
})

it('MCP service copies configuration through the main process and revokes old keys on rotation', async t => {
  let token = 'e'.repeat(64)
  const service = new McpService(fixture().queries, { readOrCreate: async () => token, rotate: async () => { token = 'f'.repeat(64); return token } }, '1.0.0', () => {}, 0)
  t.after(() => service.dispose())
  await service.setEnabled(true)
  assert.equal(service.getStatus().phase, 'ready')
  assert.doesNotMatch(JSON.stringify(service.getStatus()), new RegExp(token))
  let copied = ''
  service.copyConfig('json', text => { copied = text })
  assert.equal(JSON.parse(copied).mcpServers.xjtlu.headers.Authorization, `Bearer ${token}`)
  service.copyConfig('codex', text => { copied = text })
  assert.match(copied, /\[mcp_servers.xjtlu\]/)
  const address = service.getStatus().url
  assert.ok(address)
  service.copyConfig('deepseek', text => { copied = text })
  const harness = JSON.parse(copied).xjtlu
  assert.deepEqual(harness, {
    transport: 'streamable-http',
    url: address,
    headers: { Authorization: 'Bearer ${credential:XJTLU_MCP_TOKEN}' },
    enabled: true
  })
  assert.ok(!copied.includes(token))
  service.copyConfig('workbuddy', text => { copied = text })
  const workbuddy = JSON.parse(copied).mcpServers.xjtlu
  assert.deepEqual(workbuddy, {
    type: 'streamableHttp', url: address, headers: { Authorization: `Bearer ${token}` }, timeout: 30000
  })
  service.copyConfig('mimocode', text => { copied = text })
  const mimo = JSON.parse(copied).mcp.xjtlu
  assert.deepEqual(mimo, {
    type: 'remote', url: address, oauth: false, enabled: true, headers: { Authorization: `Bearer ${token}` }
  })
  service.copyConfig('kimi', text => { copied = text })
  const kimi = JSON.parse(copied).mcpServers.xjtlu
  assert.deepEqual(kimi, { url: address, bearerTokenEnvVar: 'XJTLU_MCP_TOKEN' })
  assert.ok(!copied.includes(token))
  service.copyConfig('antigravity', text => { copied = text })
  const antigravity = JSON.parse(copied).mcpServers.xjtlu
  assert.deepEqual(antigravity, { url: address, headers: { Authorization: `Bearer ${token}` } })
  const fixtureEnv = { XJTLU_MCP_TOKEN: token }
  const clientConfigs = [
    { url: harness.url, auth: harness.headers.Authorization.replace('${credential:XJTLU_MCP_TOKEN}', fixtureEnv.XJTLU_MCP_TOKEN) },
    { url: workbuddy.url, auth: workbuddy.headers.Authorization },
    { url: mimo.url, auth: mimo.headers.Authorization },
    { url: kimi.url, auth: `Bearer ${fixtureEnv[kimi.bearerTokenEnvVar as keyof typeof fixtureEnv]}` },
    { url: antigravity.url, auth: antigravity.headers.Authorization }
  ]
  for (const { url, auth } of clientConfigs) {
    const client = await connect(url, auth.slice('Bearer '.length))
    try {
      assert.equal((await client.listTools()).tools.length, MCP_TOOL_NAMES.length)
      const status = await client.callTool({ name: 'get_connection_status', arguments: {} })
      assert.equal((status.structuredContent as { ok?: boolean } | undefined)?.ok, true)
    } finally {
      await client.close()
    }
  }
  service.copyConfig('url', text => { copied = text })
  const connectorUrl = copied
  assert.equal(connectorUrl, service.getStatus().url)
  service.copyConfig('bearer', text => { copied = text })
  assert.equal(copied, `Bearer ${token}`)
  const connector = await connect(connectorUrl, copied.slice('Bearer '.length))
  assert.equal((await connector.listTools()).tools.length, MCP_TOOL_NAMES.length)
  const connectorStatus = await connector.callTool({ name: 'get_connection_status', arguments: {} })
  assert.equal((connectorStatus.structuredContent as { ok?: boolean } | undefined)?.ok, true)
  const { serverVersion, integrations } = (connectorStatus.structuredContent as any).data
  assert.equal(serverVersion, service.getStatus().version)
  assert.equal(serverVersion, '1.0.0')
  assert.deepEqual(Object.keys(integrations).sort(), ['antigravity', 'codex', 'deepseek', 'doubao', 'kimi', 'mimo', 'workbuddy'])
  for (const integration of Object.values(integrations) as { version: string }[]) assert.equal(integration.version, serverVersion)
  assert.equal(integrations.doubao.kind, 'manual')
  assert.equal(integrations.mimo.kind, 'registry')
  assert.equal(integrations.kimi.kind, 'mcp')
  assert.equal(integrations.codex.kind, 'plugin')
  await connector.close()
  const old = token
  await service.rotateKey()
  const url = service.getStatus().url!
  assert.equal((await post(url, { Authorization: `Bearer ${old}` })).status, 401)
  const client = await connect(url, token)
  await client.close()
  await service.setEnabled(false)
  assert.equal(service.getStatus().phase, 'stopped')
  assert.throws(() => service.copyConfig('token', () => {}), /先开启/)
})

it('MCP key rotation reports storage and listener failures separately and can recover', async t => {
  const token = 'd'.repeat(64)
  const busy = await startCampusMcp(fixture().queries, token, '1.0.0', 0)
  let canStore = false
  const service = new McpService(fixture().queries, {
    readOrCreate: async () => token,
    rotate: async () => { if (!canStore) throw Error('storage'); return token }
  }, '1.0.0', () => {}, Number(new URL(busy.url).port))
  t.after(() => service.dispose())
  try {
    await assert.rejects(service.rotateKey(), /重置失败/)
    assert.equal(service.getStatus().phase, 'error')
    canStore = true
    await assert.rejects(service.rotateKey(), /密钥已重置/)
    assert.equal(service.getStatus().phase, 'error')
    assert.equal(service.getStatus().url, null)
  } finally { await busy.close() }
  await service.setEnabled(true)
  assert.equal(service.getStatus().phase, 'ready')
})
