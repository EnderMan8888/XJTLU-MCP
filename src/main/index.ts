import { app, BrowserWindow, clipboard, ipcMain, Menu, net, protocol, safeStorage, session, shell, Tray } from 'electron'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AmsService } from './ams-service'
import { CredentialStore } from '../infrastructure/credential-store'
import { EbridgeCache } from '../infrastructure/ebridge-cache'
import { newSchoolAccount, type CredentialActionResult } from '../shared/credentials'
import { AccountService } from '../services/account-service'
import { EbridgeService } from './ebridge-service'
import { LibraryService } from './library-service'
import { todayCourses } from '../shared/today-courses'
import { beijingDate } from '../shared/academic-calendar'
import { ebridgeTimetableForDate } from '../shared/ebridge-timetable'
import { amsRelativeDays } from '../shared/module-attendance'
import { CampusQueries } from '../mcp/campus-queries'
import { McpKeyStore } from '../infrastructure/mcp-key-store'
import { McpService } from './mcp-service'
import { agentDisplayPath } from './agent-display-path'
import { codexPluginLink, inspectCodexAgent, installCodexAgent, refreshCodexLanguage, uninstallCodexAgent } from './codex-plugin'
import { inspectMimoAgent, saveMimoInstall, uninstallMimo } from './mimo-code'
import { inspectWorkbuddyAgent, saveWorkbuddyInstall, uninstallWorkbuddy } from './workbuddy'
import { inspectDeepseekAgent, installDeepseekPlugin, saveDeepseekKey, uninstallDeepseekPlugin } from './deepseek-harness'
import { inspectKimiAgent, installKimiCode, uninstallKimiCode } from './kimi-code'
import { inspectAntigravityAgent, installAntigravity, uninstallAntigravity } from './antigravity'
import { AGENT_CLIENTS, AGENT_INTEGRATIONS } from '../shared/mcp'
import { cleanAgentVersion, compareAgentVersion } from '../shared/agent-version'
import { LmcService } from './lmc-service'
import { LMC_ASSIGNMENT_INTEGRITY_URL } from '../shared/lmc'
import { MailService } from './mail-service'
import { MailArchive } from '../infrastructure/mail-archive'
import { MailError } from '../providers/outlook-mail'
import type { MailReadResult } from '../shared/mail'
import { AutoReloginStore } from '../infrastructure/auto-relogin-store'
import { AutoRelogin } from '../services/auto-relogin'
import { AcademicCalendarService } from '../services/academic-calendar'
import { AUTO_RELOGIN_SERVICES, type SchoolService } from '../shared/auto-relogin'
import { z } from 'zod'
import { language, languages, setLanguage, t } from '../shared/i18n'
import trayIcon from './assets/tray.ico?asset'

const here = dirname(fileURLToPath(import.meta.url))
const smoke = process.argv.includes('--smoke-test')
// Keep development credentials and Chromium files out of the repository.
app.setPath('userData', smoke ? resolve('.scratch/smoke-profile') : join(app.getPath('appData'), 'XJTLU-MCP-AMS'))
// Retain the existing profile identity so previously encrypted credentials and
// SSO state remain usable while the visible product becomes an aggregate app.
app.setName('XJTLU-MCP AMS')
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

const maintenanceQuit = '--quit-for-maintenance'
const maintenanceCheck = '--check-for-maintenance'
const singleInstance = app.requestSingleInstanceLock()
if (process.argv.includes(maintenanceCheck)) app.exit(singleInstance ? 0 : 2)
else if (!singleInstance || process.argv.includes(maintenanceQuit)) app.quit()
else {
  let main: BrowserWindow | null = null
  let mail: MailService
  let tray: Tray | null = null
  let quitting = false
  let ams: AmsService
  let ebridge: EbridgeService
  let library: LibraryService
  let mcp: McpService
  let lmc: LmcService
  let ebridgeRefreshChecked=false
  let moduleAttendanceKey=''
  let campusTimer: ReturnType<typeof setInterval> | undefined
  const syncTodayAttendance=():void=>{
    if(!ams||!ebridge)return
    const a=ams.getState(),e=ebridge.getState()
    if (a.phase === 'authenticating' || a.phase === 'expired' || a.phase === 'idle') moduleAttendanceKey = ''
    if(a.phase!=='connected'||e.phase!=='connected'||!a.moduleSnapshot||!e.timetableAt||!e.timetableTerm)return
    const today=todayCourses(e,a)
    if(!today.known||!today.rows.length)return
    const query={date:today.date,term:{academicYear:e.timetableTerm.year,semester:`SEM${e.timetableTerm.semester}`},moduleCodes:[...new Set(today.rows.map(r=>r.code))].sort()}
    const key=JSON.stringify([query,e.timetableAt,a.moduleSnapshot.fetchedAt,today.week])
    if(key===moduleAttendanceKey)return
    moduleAttendanceKey=key
    void ams.loadModuleAttendance(query).catch(()=>console.error('Module attendance query could not complete.'))
  }
  let homeReported=false
  const reportToday=():void=>{
    if(!process.argv.includes('--inspect-home')||homeReported||!ams||!ebridge)return
    const a=ams.getState(),e=ebridge.getState()
    if(!e.timetableAt||e.calendar.loading||!a.moduleSnapshot)return
    const today=todayCourses(e,a)
    if(today.rows.length&&(!today.snapshot||today.snapshot.loading))return
    console.log('HOME_TODAY',JSON.stringify({source:'AMS Module Detail',known:today.known,week:today.week,courses:today.rows.length,matched:today.rows.filter(r=>r.attendance!=='unmatched'&&r.attendance!=='unavailable').length,unmatched:today.rows.filter(r=>r.attendance==='unmatched').length,issue:today.snapshot?.issue??null}))
    console.log('TIMETABLE_ROOMS',JSON.stringify(amsRelativeDays().map(day=>{const result=ebridgeTimetableForDate(e,day.date);return {day:day.label,known:result.known,courses:result.rows.length,withRoom:result.rows.filter(row=>!!row.room).length}})))
    homeReported=true
  }
  const devUrl = process.env.ELECTRON_RENDERER_URL

  const showWorkbench = (): void => {
    if (!main || main.isDestroyed() || quitting) return
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
  }

  const updateWindowLanguage = (): void => {
    if (main && !main.isDestroyed()) main.setTitle(smoke ? t('XJTLU-MCP · UI 测试') : t('XJTLU-MCP · 校园信息中心'))
    if (!tray || tray.isDestroyed()) return
    tray.setToolTip(t('XJTLU-MCP · 校园工作台'))
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: t('打开校园工作台'), click: showWorkbench },
      { type: 'separator' },
      { label: t('退出 XJTLU-MCP'), click: () => app.quit() }
    ]))
  }

  const trustedSender = (event: Electron.IpcMainInvokeEvent): void => {
    const frame = event.senderFrame
    if (!main || event.sender !== main.webContents || frame !== main.webContents.mainFrame ||
      (devUrl ? new URL(frame.url).origin !== new URL(devUrl).origin : !frame.url.startsWith('app://desktop/'))) {
      throw new Error('Unsupported caller')
    }
  }

  void app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    const root = resolve(here, '../renderer')
    protocol.handle('app', async (request) => {
      try {
        const url = new URL(request.url)
        if (url.hostname !== 'desktop' || request.method !== 'GET') return new Response(null, { status: 403 })
        const file = resolve(root, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`)
        if (!file.startsWith(root + sep)) return new Response(null, { status: 403 })
        const response = await net.fetch(pathToFileURL(file).href)
        const headers = new Headers(response.headers)
        headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
        return new Response(response.body, { status: response.status, headers })
      } catch { return new Response(null, { status: 404 }) }
    })

    const userData = app.getPath('userData')
    const localCrypto = {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: (plaintext: string) => safeStorage.encryptStringAsync(plaintext),
      decrypt: async (ciphertext: Buffer) => (await safeStorage.decryptStringAsync(ciphertext)).result
    }
    const store = new CredentialStore(userData, localCrypto)
    const account = new AccountService(store, (status) => { if (main && !main.isDestroyed()) main.webContents.send('account:changed', status) })
    const credentialAction = async (operation: () => Promise<void>): Promise<CredentialActionResult> => {
      try { await operation(); return { ok: true, message: '已完成。', status: await account.status() } }
      catch (error) { return { ok: false, message: error instanceof Error ? error.message : '操作未完成，请重试。', status: await account.status() } }
    }
    ams = new AmsService((state) => { if (main && !main.isDestroyed()) main.webContents.send('ams:state', state);syncTodayAttendance();reportToday() }, account)
    account.subscribe(ams)
    const calendars = new AcademicCalendarService(userData, calendar => ebridge.setCalendar(calendar))
    let timetableYear: string | undefined
    ebridge = new EbridgeService((state) => {
      if (main && !main.isDestroyed()) main.webContents.send('ebridge:state', state)
      if (!smoke && timetableYear !== state.timetableTerm?.year) {
        timetableYear = state.timetableTerm?.year
        void calendars.refresh(timetableYear)
      }
      syncTodayAttendance();reportToday()
      if(process.argv.includes('--check-ebridge-refresh')&&state.phase==='connected'&&!ebridgeRefreshChecked){ebridgeRefreshChecked=true;setTimeout(()=>{void ebridge.refresh().catch(()=>console.error('eBridge refresh check failed.'))},0)}
    }, account, process.argv.includes('--inspect-ebridge'), new EbridgeCache(userData, localCrypto))
    account.subscribe(ebridge)
    await calendars.restore()
    await ebridge.restoreLocalCache()
    if (!smoke) {
      void calendars.refresh(timetableYear)
      // The workbench may stay in the tray across midnight or resume after sleep.
      // Only refresh attendance on a date change, with both sessions connected.
      let lastDay = beijingDate()
      let lastCheck = Date.now()
      campusTimer = setInterval(() => {
        const now = Date.now()
        const day = beijingDate(now)
        const changed = day !== lastDay
        lastDay = day
        if (changed || now < lastCheck || now - lastCheck >= 3_600_000) {
          lastCheck = now
          void calendars.refresh(timetableYear)
        }
        if (changed) syncTodayAttendance()
      }, 60_000)
    }
    library = new LibraryService((state) => { if (main && !main.isDestroyed()) main.webContents.send('library:state',state) },account,process.argv.includes('--inspect-library'))
    account.subscribe(library)
    lmc = new LmcService(state => { if (main && !main.isDestroyed()) main.webContents.send('lmc:state', state) }, account)
    account.subscribe(lmc)
    const mailArchive = new MailArchive(userData, localCrypto)
    await mailArchive.load()
    const reloginSettings = new AutoReloginStore(userData)
    await reloginSettings.load()
    setLanguage(reloginSettings.getLanguage())
    mail = new MailService(account, state => { if (main && !main.isDestroyed()) main.webContents.send('mail:state', state) }, mailArchive,
      () => !quitting && reloginSettings.enabled('mail') ? main : null)
    account.subscribe(mail)
    const connections = {
      ams: { phase: () => ams.getState().phase, connect: () => ams.reconnect(false) },
      ebridge: { phase: () => ebridge.getState().phase, connect: () => ebridge.connect() },
      library: { phase: () => library.getState().booking.phase, connect: () => library.connect() },
      lmc: { phase: () => lmc.getState().phase, connect: () => lmc.connect() }
    }
    const relogin = new AutoRelogin(connections, service => reloginSettings.enabled(service))
    const connect = {
      ams: () => ams.openLogin(true),
      ebridge: () => ebridge.connect(true),
      library: () => library.connect(true),
      lmc: () => lmc.connect(true),
      mail: async () => { if (main && !quitting) await mail.open(main, 'campus') }
    }
    const queries = new CampusQueries({ ams, ebridge, library, lmc, mail }, Date.now, relogin, connect)
    account.subscribe({
      cancelAccountAutomation: async () => { relogin.cancelPending(); queries.cancelPending() },
      accountChanged: (previous, current) => {
        if (newSchoolAccount(previous, current)) {
          moduleAttendanceKey = ''
          queries.invalidate()
        }
      }
    })
    function requireConnection(service: SchoolService): never {
      const phase = connections[service].phase()
      if (phase === 'loading' || phase === 'authenticating') throw new Error('学校连接正在恢复，请稍后重试。')
      if (phase === 'verification-required') throw new Error('请在学校窗口完成验证后重试。')
      if (phase === 'manual-login-required') throw new Error('请在桌面应用选择「手动登录」或「自动重试」。')
      throw new Error('请连接学校账号后重试。')
    }
    async function readSchool<T>(service: SchoolService, read: () => Promise<T>, afterReconnect = read): Promise<T> {
      const result = await relogin.read(service, async () => ({ value: await read() }), async () => ({ value: await afterReconnect() }))
      return result ? result.value : requireConnection(service)
    }
    async function refreshSchool(service: SchoolService, read: () => Promise<void>, explicitRefresh: () => Promise<void>): Promise<void> {
      const phase = connections[service].phase()
      if (phase !== 'connected' && !(phase === 'expired' && reloginSettings.enabled(service))) return explicitRefresh()
      await readSchool(service, read, async () => {})
    }
    mcp = new McpService(queries, new McpKeyStore(app.getPath('userData'), {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: value => safeStorage.encryptStringAsync(value),
      decrypt: async value => (await safeStorage.decryptStringAsync(value)).result
    }), app.getVersion(), state => { if (main && !main.isDestroyed()) main.webContents.send('mcp:state', state) })
    const agentClient = z.enum(AGENT_CLIENTS)
    const appData = app.getPath('appData')
    const agentDisplayRoots = {
      appPath: app.getAppPath(), appData,
      localAppData: process.env.LOCALAPPDATA, userProfile: homedir()
    }
    const version = app.getVersion()
    const codexCatalog = join(userData, 'agent-plugins', 'codex')
    const clients = {
      codex: {
        inspect: (token: string) => inspectCodexAgent(codexCatalog, app.getAppPath(), token, version),
        install: (token: string) => installCodexAgent(codexCatalog, app.getAppPath(), token, version),
        uninstall: uninstallCodexAgent
      },
      deepseek: {
        inspect: (token: string) => inspectDeepseekAgent(appData, token, version),
        install: async (token: string) => {
          await installDeepseekPlugin(appData, userData, version)
          await saveDeepseekKey(appData, token)
        },
        uninstall: () => uninstallDeepseekPlugin(appData)
      },
      workbuddy: {
        inspect: inspectWorkbuddyAgent,
        install: async (token: string) => { await saveWorkbuddyInstall(token) },
        uninstall: async () => { await uninstallWorkbuddy() }
      },
      mimo: {
        inspect: (token: string) => inspectMimoAgent(token, version),
        install: (token: string, url: string) => saveMimoInstall(token, url, version),
        uninstall: uninstallMimo
      },
      kimi: { inspect: inspectKimiAgent, install: installKimiCode, uninstall: uninstallKimiCode },
      antigravity: {
        inspect: inspectAntigravityAgent,
        install: (token: string, url: string) => installAntigravity(token, url),
        uninstall: async () => { await uninstallAntigravity() }
      }
    }
    const readMail = async <T>(operation: () => Promise<T>): Promise<MailReadResult<T>> => {
      try { return { ok: true, value: await operation() } }
      catch (error) { return { ok: false, message: error instanceof MailError ? error.message : '无法读取邮箱，请重试。' } }
    }
    const handlers = {
      'settings:get-language': language,
      'settings:set-language': async (value: unknown) => {
        const next = await reloginSettings.setLanguage(z.enum(languages).parse(value))
        setLanguage(next)
        updateWindowLanguage()
        await refreshCodexLanguage(codexCatalog, app.getAppPath()).catch(() => {
          console.warn('Could not update the local Codex catalogue text.')
        })
        return next
      },
      'settings:get-auto-relogin': () => reloginSettings.get(),
      'settings:set-auto-relogin': (value: unknown) => {
        const { service, enabled } = z.object({ service: z.enum(AUTO_RELOGIN_SERVICES), enabled: z.boolean() }).strict().parse(value)
        return reloginSettings.set(service, enabled)
      },
      'settings:get-connect-all-on-startup': () => reloginSettings.getConnectAllOnStartup(),
      'settings:set-connect-all-on-startup': (value: unknown) => reloginSettings.setConnectAllOnStartup(z.boolean().parse(value)),
      'settings:connect-all': () => {
        if (!main || quitting) return
        void connect.ams().catch(() => console.error('AMS connection failed.'))
        void connect.ebridge().catch(() => console.error('eBridge connection failed.'))
        void connect.library().catch(() => console.error('Library connection failed.'))
        void connect.lmc().catch(() => console.error('LMC connection failed.'))
        const mailPhase = mail.getState().phase
        if (mailPhase !== 'connected' && mailPhase !== 'authenticating') {
          void connect.mail().catch(() => console.error('Mail connection failed.'))
        }
      },
      'lmc:get-state': () => lmc.getState(),
      'mail:restore': () => {
        if (main && !quitting) return mail.restore(main)
        return undefined
      },
      'mail:open': (value: unknown) => {
        if (!main || quitting) return
        return mail.open(main, z.enum(['campus', 'manual']).parse(value))
      },
      'mail:get-state': () => mail.getState(),
      'mail:list': (value: unknown) => {
        const { folder, offset } = z.object({ folder: z.enum(['inbox', 'sentitems']), offset: z.number().int().nonnegative() }).strict().parse(value)
        return readMail(() => mail.displayList(folder, offset))
      },
      'mail:read': (value: unknown) => {
        const id = z.string().min(1).max(4096).parse(value)
        return readMail(() => mail.displayMessage(id))
      },
      'mail:history': (value: unknown) => readMail(() => mail.history(z.enum(['inbox', 'sentitems']).parse(value))),
      'mail:set-archive-enabled': (value: unknown) => mail.setArchiveEnabled(z.boolean().parse(value)),
      'mail:clear-archive': () => mail.clearArchive(),
      'mail:disconnect': () => mail.disconnect(),
      'mail:set-send-enabled': (value: unknown) => mail.setSendEnabled(z.boolean().parse(value)),
      'lmc:connect': connect.lmc,
      'lmc:refresh': () => refreshSchool('lmc', () => lmc.refresh(), () => lmc.refresh()),
      'lmc:show-login': () => lmc.showLogin(),
      'lmc:disconnect': () => lmc.disconnect(),
      'lmc:set-submit-enabled': (value: unknown) => lmc.setSubmitEnabled(z.boolean().parse(value)),
      'lmc:open-assignment-integrity-requirements': () => shell.openExternal(LMC_ASSIGNMENT_INTEGRITY_URL),
      'lmc:load-course': (id: unknown) => readSchool('lmc', () => lmc.loadCourse(id)),
      'lmc:load-course-grades': (id: unknown) => readSchool('lmc', () => lmc.loadCourseGrades(id)),
      'lmc:load-activity-result': (value: unknown) => {
        const { id, refresh } = z.object({ id: z.string().max(200), refresh: z.boolean().optional() }).strict().parse(value)
        return readSchool('lmc', () => lmc.loadActivityResult(id, refresh))
      },
      'lmc:load-folder': (id: unknown) => readSchool('lmc', () => lmc.loadFolder(id)),
      'lmc:notifications': (value: unknown) => {
        const more = z.boolean().parse(value)
        return readSchool('lmc', () => lmc.loadNotifications(more))
      },
      'lmc:notification-attachments': (notificationId: unknown) => readSchool('lmc', () => lmc.loadNotificationAttachments(notificationId)),
      'lmc:download': async (id: unknown) => {
        if (!await relogin.ensureConnected('lmc')) return requireConnection('lmc')
        return lmc.download(id)
      },
      'lmc:download-attachment': async (value: unknown) => {
        const { id, notificationId } = z.object({ id: z.string().max(200), notificationId: z.string().min(1).max(200) }).strict().parse(value)
        if (!await relogin.ensureConnected('lmc')) return requireConnection('lmc')
        return lmc.download(id, notificationId)
      },
      'lmc:cancel-download': (id: unknown) => lmc.cancelDownload(id),
      'lmc:reveal-download': (id: unknown) => lmc.revealDownload(id),
      'lmc:open-source': (value: unknown) => lmc.openSource(z.union([z.object({ kind: z.literal('home') }).strict(), z.object({ kind: z.enum(['course', 'activity', 'notification', 'grades']), id: z.string().min(1).max(200) }).strict()]).parse(value)),
      'mcp:get-status': () => mcp.getStatus(),
      'mcp:open-codex-plugin': async () => {
        await shell.openExternal(await codexPluginLink(codexCatalog, app.getAppPath()))
      },
      'mcp:get-agent-install-status': async (value: unknown) => {
        const status = await mcp.inspectClient(clients[agentClient.parse(value)].inspect)
        const locations = status.locations.map(({ label, path }) => ({ label, path: agentDisplayPath(path, agentDisplayRoots) }))
        return { ...status, version: cleanAgentVersion(status.version), locations }
      },
      'mcp:install-agent': (value: unknown) => {
        const client = agentClient.parse(value)
        return mcp.pairClient(async (token, url) => {
          // Recheck on the serialized install path in case the client changed
          // since the card was rendered. Never silently downgrade a plugin.
          if (AGENT_INTEGRATIONS[client] !== 'mcp') {
            const status = await clients[client].inspect(token)
            if (compareAgentVersion(status.version, version) === 'newer') throw new Error('本机插件版本较新，请先更新工作台。')
          }
          await clients[client].install(token, url)
        })
      },
      'mcp:uninstall-agent': (value: unknown) => mcp.uninstallClient(clients[agentClient.parse(value)].uninstall),
      'mcp:open-doubao-setup': async () => {
        const link = 'doubaoapp://doubaoapp/open-url?needlaunchlog=1&channel=chat&url=https%3A%2F%2Fwww.doubao.com%2Fchat%2Fskills'
        if (process.platform !== 'win32' || !app.getApplicationNameForProtocol(link)) {
          throw new Error('Doubao desktop launch handler unavailable')
        }
        mcp.copyConfig('url', text => clipboard.writeText(text))
        await shell.openExternal(link)
      },
      'mcp:copy-config': (value: unknown) => {
        const format = z.enum(['json', 'codex', 'deepseek', 'mimocode', 'workbuddy', 'kimi', 'antigravity', 'token', 'url', 'bearer']).parse(value)
        mcp.copyConfig(format, text => clipboard.writeText(text))
      },
      'mcp:set-enabled': (value: unknown) => { if (typeof value !== 'boolean') throw new Error('Unsupported setting'); return mcp.setEnabled(value) },
      'mcp:rotate-key': () => mcp.rotateKey(),
      'ams:get-state': () => ams.getState(),
      'ams:open-login': connect.ams,
      'ams:refresh': () => refreshSchool('ams', () => ams.refresh(true, false), () => ams.refresh()),
      'ams:clear-session': () => ams.clearSession(),
      'ams:open-source': () => ams.openSource(),
      'ams:open-module-source': () => ams.openModuleSource(),
      'ams:reconnect': () => ams.reconnect(),
      'ams:show-login': () => ams.showLogin(),
      'ams:set-term': (value: unknown) => ams.setTerm(value),
      'ams:load-schedule-attendance': (value: unknown) => readSchool('ams', () => ams.loadScheduleAttendance(value, ebridge.getState())),
      'ebridge:get-state': () => ebridge.getState(),
      'ebridge:refresh-calendar': () => calendars.refresh(timetableYear, true),
      'ebridge:connect': connect.ebridge,
      'ebridge:refresh': () => refreshSchool('ebridge', () => ebridge.refresh(false), () => ebridge.refresh()),
      'ebridge:local-cache': (value: unknown) => ebridge.setLocalCache(z.boolean().parse(value)),
      'ebridge:grades': () => readSchool('ebridge', () => ebridge.loadGrades()),
      'ebridge:grade-source': (value: unknown) => ebridge.openGradeSource(z.enum(['components', 'records']).parse(value)),
      'ebridge:show-login': () => ebridge.showLogin(),
      'ebridge:open-source': (value: unknown) => { if (value !== 'courses' && value !== 'timetable' && value !== 'exams' && value !== 'grades') throw new Error('Unsupported view'); return ebridge.openSource(value) },
      'ebridge:disconnect': () => ebridge.disconnect(),
      'library:get-state': () => library.getState(),
      'library:refresh': () => library.refresh(),
      'library:connect': connect.library,
      'library:show-login': () => library.showLogin(),
      'library:search': (value: unknown) => readSchool('library', () => library.searchSeats(value)),
      'library:prepare': (value:unknown) => library.prepareBooking(value),
      'library:submit': (value:unknown) => { if(!value||typeof value!=='object'||!('id'in value)||!('acceptedNotice'in value)||!('captcha'in value))throw new Error('Unsupported booking');return library.submitBooking(value.id,value.acceptedNotice,value.captcha) },
      'library:agent-review': (id:unknown) => library.agentBookings.review(z.uuid().parse(id)),
      'library:agent-cancel': (id:unknown) => library.agentBookings.cancel(z.uuid().parse(id)),
      'library:agent-submit': (value:unknown) => {
        const {requestId,draftId,acceptedNotice,captcha}=z.object({requestId:z.uuid(),draftId:z.uuid(),acceptedNotice:z.boolean(),captcha:z.string().max(1000)}).strict().parse(value)
        return library.agentBookings.submit(requestId,draftId,acceptedNotice,captcha)
      },
      'library:captcha': () => library.getCaptcha(),
      'library:reservations': () => readSchool('library', () => library.getReservations()),
      'library:operate-reservation': (input: unknown) => library.operateReservation(input),
      'library:open-source': () => library.openSource(),
      'account:get-status': () => account.status(),
      'account:save': (value: unknown) => credentialAction(() => account.save(value)),
      'account:forget': () => credentialAction(() => account.forget())
    }
    for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, (event, value: unknown) => { trustedSender(event); return handler(value) })

    main = new BrowserWindow({
      title: t('XJTLU-MCP · 校园信息中心'), width: 1220, height: 860, minWidth: 940, minHeight: 680,
      backgroundColor: '#f6f7fb', autoHideMenuBar: true,
      webPreferences: { preload: join(here, '../preload/index.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true }
    })
    if (process.platform === 'win32') {
      try {
        tray = new Tray(trayIcon)
        tray.on('click', showWorkbench)
        updateWindowLanguage()
      } catch {
        tray?.destroy()
        tray = null
        console.error('The system tray could not start.')
      }
    }
    main.on('close', (event) => {
      if (quitting || !tray || tray.isDestroyed()) return
      event.preventDefault()
      main?.hide()
    })
    main.on('session-end', () => app.quit())
    main.on('closed', () => {
      main = null
      if (!quitting) app.quit()
    })
    main.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    main.webContents.on('will-navigate', (event) => event.preventDefault())
    if (devUrl) await main.loadURL(devUrl)
    else await main.loadURL('app://desktop/index.html')
    showWorkbench()
    void mcp.setEnabled(true)
    if (smoke) main.setTitle(t('XJTLU-MCP · UI 测试'))
    const connectAll = !smoke && !process.argv.includes('--inspect-lmc') && reloginSettings.getConnectAllOnStartup()
    const inspectStartup = !smoke && (process.argv.includes('--inspect-home') || process.argv.includes('--inspect-ebridge') || process.argv.includes('--check-ebridge-refresh'))
    if (connectAll || inspectStartup) void ams.openLogin().catch(() => console.error('AMS initial connection failed.'))
    if (connectAll || inspectStartup) void ebridge.connect().catch(() => console.error('eBridge initial connection failed.'))
    if (!smoke && (connectAll || process.argv.includes('--connect-lmc'))) void lmc.connect().catch(() => console.error('LMC connection failed.'))
    if (!smoke && process.argv.includes('--read-library')) void library.refresh().catch(() => console.error('Library query failed.'))
    if (!smoke && (connectAll || process.argv.includes('--connect-library'))) void library.connect().catch(() => console.error('Library connection failed.'))
    if (connectAll && main && !quitting) void mail.restore(main).catch(() => console.error('Mail initial connection failed.'))
  }).catch(() => { console.error('The desktop application could not start.'); app.quit() })

  app.on('second-instance', (_event, argv) => {
    if (argv.includes(maintenanceQuit)) app.quit()
    else if (!argv.includes(maintenanceCheck)) showWorkbench()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', () => {
    if (quitting) return
    quitting = true
    clearInterval(campusTimer)
    tray?.destroy()
    tray = null
    void mcp?.dispose()
    lmc?.dispose(); ams?.dispose(); ebridge?.dispose(); library?.dispose(); mail?.dispose()
  })
}
