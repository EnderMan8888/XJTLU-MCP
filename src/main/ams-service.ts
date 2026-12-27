import { t } from '../shared/i18n/index.ts'
import { BrowserWindow, session, type Session } from 'electron'
import { AmsError, fetchTimetable } from '../providers/ams'
import { academicTermSchema, fetchModuleSnapshot, fetchTermOptions } from '../providers/ams-modules'
import { fetchModuleRecords, moduleAttendanceQuerySchema } from '../providers/ams-module-records'
import { AMS_ENTRY, AMS_MODULE_SOURCE, AMS_ORIGIN, AMS_SOURCE, canRetrySchoolLogin, initialState, schoolLoginAction, type AmsState } from '../shared/ams'
import type { AcademicTerm, ModuleAttendanceSnapshot } from '../shared/modules'
import { amsRelativeDays, attendanceForDay } from '../shared/module-attendance'
import { ebridgeTimetableForDate } from '../shared/ebridge-timetable'
import type { EbridgeState } from '../shared/ebridge'
import { newSchoolAccount, type CredentialStatus } from '../shared/credentials'
import { SessionCleanup } from '../services/session-cleanup'
import type { AccountConsumer, AccountService } from '../services/account-service'
import { buildAutomaticLoginScript, buildLoginInspectionScript, isAuthenticationOrigin, isCredentialPage, SCHOOL_VERIFICATION_MESSAGE } from '../security/login-policy'
import { isAbortedNavigation, schoolLoginFailure, SCHOOL_MANUAL_LOGIN_MESSAGE, showSchoolLoginWindow } from './school-login-window'

function isSchoolUrl(raw: string): boolean {
  try { const url = new URL(raw); return url.protocol === 'https:' && !url.username && !url.password && (url.hostname === 'xjtlu.edu.cn' || url.hostname.endsWith('.xjtlu.edu.cn')) } catch { return false }
}
function isAmsPage(raw: string): boolean {
  try { const url = new URL(raw); return url.origin === AMS_ORIGIN && url.pathname.startsWith('/studentpc/') } catch { return false }
}
function message(error: unknown): string { return error instanceof AmsError ? error.message : '读取失败，请稍后重试。' }

export class AmsService implements AccountConsumer {
  private school: Session
  private login: BrowserWindow | null = null
  private sourceWindows = new Set<BrowserWindow>()
  private state = initialState()
  private pending: Promise<void> | null = null
  private attendanceGeneration=0
  private scheduleAttendanceGeneration=new Map<string,number>()
  private automaticPending: Promise<unknown> | null = null
  private watch: ReturnType<typeof setInterval> | null = null
  private tickPending = false
  private generation = 0
  private credentialGeneration = 0
  private submitted = false
  private manual = false
  private deadline = 0
  private explicitWindow = false
  private authenticating = false
  private recoveries = 0
  private token = ''
  private currentTerm: AcademicTerm | null = null
  private selectedTerm: AcademicTerm | null = null
  private disposed = false
  private readonly cleanup = new SessionCleanup(async () => {
    await this.school.clearStorageData()
    await this.school.clearCache()
  })

  constructor(private readonly publish: (state: AmsState) => void, private readonly account: AccountService) {
    this.school = session.fromPartition('persist:xjtlu-ams')
    this.school.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    this.school.setPermissionCheckHandler(() => false)
    this.school.on('will-download', (event) => event.preventDefault())
    this.school.webRequest.onBeforeRequest({ urls: ['http://ams.xjtlu.edu.cn/*'] }, (details, callback) => {
      const url = new URL(details.url); url.protocol = 'https:'; callback({ redirectURL: url.href })
    })
  }

  getState(): AmsState { return structuredClone(this.state) }
  private update(next: Partial<AmsState>): void { if (!this.disposed) { this.state = { ...this.state, ...next }; this.publish(this.getState()) } }
  private stopWatch(): void { if (this.watch) clearInterval(this.watch); this.watch = null }

  private dropSessionToken(): void {
    this.token = ''
    // Old requests will no longer pass valid(). Clear their pending flags
    // before publishing the next phase, retaining any previously read marks.
    for (const snapshot of [this.state.moduleAttendance, ...Object.values(this.state.scheduleAttendance)]) {
      if (!snapshot?.loading) continue
      snapshot.loading = false
      snapshot.issue = '单节考勤读取未完成，请刷新 AMS 数据后重试。'
    }
  }

  private attention(text: string): void {
    const newlyRequired = this.state.phase !== 'verification-required'
    this.manual = true
    if (newlyRequired || this.state.message !== text) this.update({ phase: 'verification-required', message: text })
    if (newlyRequired) showSchoolLoginWindow(this.login)
  }

  private fail(text: string): void {
    this.authenticating = false
    this.stopWatch()
    this.update({ phase: 'error', message: text })
  }

  private loginFailed(message: string, keepWatching = this.manual): void {
    if (!keepWatching) { this.authenticating = false; this.stopWatch() }
    const text = schoolLoginFailure(message, keepWatching)
    if (this.state.phase !== 'manual-login-required' || this.state.message !== text) this.update({ phase: 'manual-login-required', message: text })
  }

  private beginLogin(show: boolean, target = AMS_ENTRY, manual = false): void {
    if (this.disposed) return
    this.generation++
    this.credentialGeneration++
    this.pending = null
    this.submitted = false
    this.manual = manual
    this.dropSessionToken()
    this.currentTerm = null
    this.stopWatch()
    this.authenticating = false
    const previous = this.login
    this.login = null
    previous?.destroy()
    this.closeSourceWindows()
    this.explicitWindow = show
    this.authenticating = true
    this.deadline = Date.now() + 60_000
    const win = new BrowserWindow({
      title: t('西浦官方认证 · AMS'), width: 1180, height: 800, minWidth: 800, show,
      autoHideMenuBar: true,
      webPreferences: { session: this.school, nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false }
    })
    this.login = win
    win.webContents.setWindowOpenHandler(({ url }) => { if (isSchoolUrl(url)) void win.loadURL(url).catch(() => {}); return { action: 'deny' } })
    win.webContents.on('will-navigate', (event, url) => { if (!isSchoolUrl(url)) event.preventDefault() })
    win.webContents.on('will-redirect', (event, url) => { if (!isSchoolUrl(url)) event.preventDefault() })
    const probe = (): void => { void this.tickAuthentication() }
    win.webContents.on('did-finish-load', probe)
    win.webContents.on('did-navigate-in-page', probe)
    win.on('closed', () => {
      if (this.login !== win) return
      this.login = null
      this.stopWatch()
      if (this.state.phase === 'manual-login-required') this.loginFailed('认证窗口已关闭。', false)
      else if (this.authenticating) { this.authenticating = false; this.update({ phase: 'error', message: '认证窗口已关闭，可重新连接 AMS。' }) }
    })
    this.update(manual ? { phase: 'manual-login-required', message: SCHOOL_MANUAL_LOGIN_MESSAGE }
      : { phase: 'authenticating', message: '正在后台恢复学校会话，必要时自动填写账号并登录…' })
    this.watch = setInterval(probe, 700)
    void win.loadURL(target).catch(error => {
      if (!isAbortedNavigation(error) && this.login === win && !win.isDestroyed() && this.authenticating && this.state.phase !== 'verification-required') {
        this.loginFailed('学校页面加载失败，请检查网络。', false)
      }
    })
  }

  async openLogin(userInitiated = false): Promise<void> {
    if (this.cleanup.required) await this.cleanup.clear()
    if (userInitiated && canRetrySchoolLogin(this.state.phase)) return this.reconnect()
    if (this.state.phase === 'manual-login-required') return
    if (this.state.phase === 'verification-required') { await this.showLogin(); return }
    if (this.authenticating && this.login && !this.login.isDestroyed()) return
    if (this.token && this.state.phase === 'connected') { await this.refresh(); return }
    this.recoveries = 0
    this.beginLogin(false)
  }

  async showLogin(): Promise<void> {
    if (this.cleanup.required) await this.cleanup.clear()
    const win = this.login
    if (canRetrySchoolLogin(this.state.phase)) {
      if (!win || win.isDestroyed() || (!this.watch && (win.webContents.isLoadingMainFrame() || !isAuthenticationOrigin(win.webContents.getURL())))) {
        this.beginLogin(true, AMS_ENTRY, true)
        return
      }
      this.manual = true
      this.explicitWindow = true
      this.authenticating = true
      this.watch ??= setInterval(() => void this.tickAuthentication(), 700)
      this.update({ phase: 'manual-login-required', message: SCHOOL_MANUAL_LOGIN_MESSAGE })
    }
    if (win && !win.isDestroyed()) showSchoolLoginWindow(win)
    else this.beginLogin(true)
  }

  private async tickAuthentication(): Promise<void> {
    const win = this.login
    if (this.tickPending || !this.authenticating || !win || win.isDestroyed() || this.disposed) return
    this.tickPending = true
    const generation = this.generation
    try {
      if (win.webContents.isLoadingMainFrame()) return
      const url = win.webContents.getURL()
      if (isAmsPage(url)) {
        await this.readSession(generation)
        if (generation !== this.generation) return
        if (this.token && this.currentTerm) {
          this.authenticating = false
          this.stopWatch()
          await this.refresh(false)
        }
        return
      }
      if (!isAuthenticationOrigin(url)) return
      const inspection: unknown = await win.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: buildLoginInspectionScript() }])
      if (generation !== this.generation || win.isDestroyed()) return
      if (inspection === 'verification-required') { this.attention(SCHOOL_VERIFICATION_MESSAGE); return }
      if (inspection === 'login-error') { this.loginFailed('学校登录未通过。'); return }
      if (this.manual || inspection !== 'credentials' || !isCredentialPage(url) || this.submitted) return
      const credentialGeneration = this.credentialGeneration
      let saved: Awaited<ReturnType<AccountService['read']>>
      try { saved = await this.account.read() } catch {
        this.stopWatch()
        this.update({ phase: 'credentials-required', message: '保存的学校账号暂时无法解锁，请到首页更新账号设置。' })
        return
      }
      if (generation !== this.generation || credentialGeneration !== this.credentialGeneration || win.isDestroyed()) return
      if (!saved) {
        this.stopWatch()
        this.update({ phase: 'credentials-required', message: '请在“账号与设置”中保存学校账号，之后由程序自动登录。' })
        return
      }
      if (!isCredentialPage(win.webContents.getURL())) return
      this.submitted = true
      const task = win.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: buildAutomaticLoginScript(saved, `${generation}:${credentialGeneration}`) }])
      this.automaticPending = task
      let result: unknown
      try { result = await task } finally { if (this.automaticPending === task) this.automaticPending = null }
      if (generation !== this.generation || credentialGeneration !== this.credentialGeneration || win.isDestroyed()) return
      if (result === 'submitted' || result === 'already-submitted') this.update({ message: '已自动提交登录，正在等待学校认证结果…' })
      else if (result === 'verification-required') this.attention(SCHOOL_VERIFICATION_MESSAGE)
      else if (result !== 'cancelled' && result !== 'wrong-page') this.loginFailed('学校登录表单未能自动提交。')
    } catch {
      // A successful login may navigate before executeJavaScript resolves. Do
      // not resubmit; keep watching for the AMS page or a verification step.
    } finally {
      this.tickPending = false
      if (generation === this.generation && !win.isDestroyed() && this.authenticating && !this.manual && this.watch && Date.now() > this.deadline) {
        this.loginFailed('学校认证等待超时。')
      }
    }
  }

  async cancelAccountAutomation(): Promise<void> {
    this.credentialGeneration++
    const contents = this.login?.webContents
    if (contents && !contents.isDestroyed() && isAuthenticationOrigin(contents.getURL())) {
      await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: 'globalThis.__xjtluLoginAttempt = null' }]).catch(() => {})
    }
    await this.automaticPending?.catch(() => {})
  }

  accountChanged(previous: CredentialStatus, current: CredentialStatus): void {
    if (newSchoolAccount(previous, current)) {
      void this.clearSession().then(() => this.openLogin()).catch(() => this.fail('切换学校账号失败，请重试连接。'))
    } else if (current.saved && this.state.phase !== 'connected') {
      void this.reconnect().catch(() => this.fail('重新连接失败，请重试。'))
    }
  }

  async reconnect(userInitiated = true): Promise<void> {
    if (this.cleanup.required) await this.cleanup.clear()
    if (userInitiated) this.recoveries = 0
    const generation = ++this.generation
    this.authenticating = false
    this.stopWatch()
    const previous = this.login
    this.login = null
    previous?.destroy()
    this.closeSourceWindows()
    this.dropSessionToken()
    this.update({ phase: 'authenticating', message: '正在后台恢复学校会话，必要时自动填写账号并登录…' })
    try {
      await this.school.clearStorageData({ origin: AMS_ORIGIN, storages: ['localstorage'] })
    } catch {
      if (generation === this.generation && !this.disposed) this.fail('重新连接失败，请重试。')
      throw new Error('重新连接失败，请重试。')
    }
    if (generation === this.generation && !this.disposed) this.beginLogin(false)
  }

  private async readSession(generation: number): Promise<void> {
    const contents = this.login?.webContents
    if (!contents || contents.isDestroyed() || !isAmsPage(contents.getURL())) return
    const value: unknown = await contents.executeJavaScript(`(() => {
      if (location.origin !== 'https://ams.xjtlu.edu.cn') return null;
      let info = {}; try { info = JSON.parse(localStorage.getItem('userInfo') || '{}') || {}; } catch {}
      return { token: localStorage.getItem('Token') || '', academicYear: String(info.academicYear || ''), semester: String(info.semester || '') };
    })()`)
    if (generation !== this.generation || this.login?.webContents !== contents || contents.isDestroyed() || !isAmsPage(contents.getURL())) return
    if (!value || typeof value !== 'object' || !('token' in value) || typeof value.token !== 'string') return
    this.token = value.token
    const term = academicTermSchema.safeParse({ academicYear: 'academicYear' in value ? value.academicYear : '', semester: 'semester' in value ? value.semester : '' })
    if (term.success) this.currentTerm = term.data
  }

  refresh(userInitiated = true, recover = true): Promise<void> {
    if (userInitiated && this.state.phase === 'manual-login-required') return Promise.resolve()
    if (!this.token) return this.openLogin()
    if (this.pending) return this.pending
    if (userInitiated) this.recoveries = 0
    const generation = this.generation
    const task = this.performRefresh(generation, recover).finally(() => { if (this.pending === task) this.pending = null })
    this.pending = task
    return task
  }

  private expire(): void {
    this.dropSessionToken()
    this.update({ phase: 'expired', message: 'AMS 会话已过期，请重新连接。' })
  }

  private async performRefresh(generation: number, recover: boolean): Promise<void> {
    this.update({ phase: 'loading', message: '正在读取 AMS 课程列表、签到率和近期课表…' })
    const term = this.selectedTerm ?? this.currentTerm
    const fetcher = (url: string, init: RequestInit): Promise<Response> => this.school.fetch(url, init)
    const [timetable, modules, terms] = await Promise.allSettled([
      fetchTimetable(this.token, fetcher),
      fetchModuleSnapshot(this.token, term, fetcher),
      this.state.termOptions.academicYears.length ? Promise.resolve(this.state.termOptions) : fetchTermOptions(this.token, fetcher)
    ])
    if (generation !== this.generation || this.disposed || !this.token) return
    const authenticationFailure = [timetable, modules, terms].some((result) => result.status === 'rejected' && result.reason instanceof AmsError && result.reason.kind === 'auth')
    if (authenticationFailure) {
      if (!recover) { this.expire(); return }
      this.dropSessionToken()
      if (!this.manual && this.recoveries++ < 1) { await this.reconnect(false); return }
      this.loginFailed('学校会话未能建立。', false)
      return
    }
    const successful = timetable.status === 'fulfilled' || modules.status === 'fulfilled'
    if (successful) this.manual = false
    this.update({
      phase: successful ? 'connected' : 'error',
      message: successful ? timetable.status === 'fulfilled' && modules.status === 'fulfilled' ? '已更新课程列表、签到率与近期课表。' : '部分信息已更新，请查看对应视图的提示。' : 'AMS 信息读取失败，请稍后重试。',
      days: timetable.status === 'fulfilled' ? timetable.value : this.state.days,
      timetableTerm: timetable.status === 'fulfilled' ? this.currentTerm : this.state.timetableTerm,
      fetchedAt: timetable.status === 'fulfilled' ? new Date().toISOString() : this.state.fetchedAt,
      moduleSnapshot: modules.status === 'fulfilled' ? modules.value : this.state.moduleSnapshot,
      termOptions: terms.status === 'fulfilled' ? terms.value : this.state.termOptions,
      issues: { timetable: timetable.status === 'rejected' ? message(timetable.reason) : null, modules: modules.status === 'rejected' ? message(modules.reason) : terms.status === 'rejected' ? '学期选项暂时不可用，当前课程数据已保留。' : null }
    })
    if (successful && !this.explicitWindow) { this.authenticating = false; this.login?.destroy(); this.login = null }
  }

  async setTerm(input: unknown): Promise<void> {
    const parsed = academicTermSchema.safeParse(input)
    if (!parsed.success) throw new Error('请选择有效的学年和学期。')
    const options = this.state.termOptions
    if (!options.academicYears.includes(parsed.data.academicYear) || !options.semesters.includes(parsed.data.semester)) throw new Error('请选择学校提供的学年和学期。')
    this.selectedTerm = parsed.data
    await this.refresh()
  }

  async loadModuleAttendance(input:unknown,target:'home'|'schedule'='home'):Promise<void> {
    const query=moduleAttendanceQuerySchema.parse(input)
    if(!this.token)return
    const generation=this.generation,token=this.token
    const request=target==='home'?++this.attendanceGeneration:(this.scheduleAttendanceGeneration.get(query.date)??0)+1
    if(target==='schedule')this.scheduleAttendanceGeneration.set(query.date,request)
    const previous=target==='home'?this.state.moduleAttendance:this.state.scheduleAttendance[query.date]
    const same=previous?.date===query.date&&previous.term.academicYear===query.term.academicYear&&previous.term.semester===query.term.semester
    const cached=same?previous.records:[]
    const publish=(snapshot:ModuleAttendanceSnapshot):void=>this.update(target==='home'?{moduleAttendance:snapshot}:{scheduleAttendance:{...this.state.scheduleAttendance,[query.date]:snapshot}})
    publish({...query,records:cached,fetchedAt:same?previous.fetchedAt:null,loading:true,issue:null})
    const valid=():boolean=>!this.disposed&&this.generation===generation&&(target==='home'?this.attendanceGeneration:this.scheduleAttendanceGeneration.get(query.date))===request&&this.token===token
    try{
      const fetcher=(url:string,init:RequestInit):Promise<Response>=>this.school.fetch(url,init)
      const current=this.state.moduleSnapshot
      const modules=current&&current.term.academicYear===query.term.academicYear&&current.term.semester===query.term.semester?current:await fetchModuleSnapshot(token,query.term,fetcher)
      if(!valid())return
      const enrolled=new Set(modules.modules.map(m=>m.code.toUpperCase()))
      const codes=[...new Set(query.moduleCodes.map(code=>code.toUpperCase()))].filter(code=>enrolled.has(code))
      const results=await Promise.allSettled(codes.map(code=>fetchModuleRecords(token,query,code,fetcher)))
      if(!valid())return
      const authFailure = results.find(result => result.status === 'rejected' && result.reason instanceof AmsError && result.reason.kind === 'auth')
      if (authFailure?.status === 'rejected') throw authFailure.reason
      const failed=results.flatMap((r,i)=>r.status==='rejected'?[codes[i]]:[])
      const missing=query.moduleCodes.filter(code=>!enrolled.has(code.toUpperCase()))
      const records=results.flatMap(r=>r.status==='fulfilled'?r.value:[])
      // Failed courses retain only their own previous Module records, never the
      // homepage timetable status. The issue explicitly marks that stale data.
      records.push(...cached.filter(r=>failed.includes(r.moduleCode)))
      const issue=[missing.length?`AMS Module 中未找到课程：${missing.join('、')}。`:'',failed.length?`以下课程的单节考勤未更新：${failed.join('、')}。`:''].filter(Boolean).join(' ')
      publish({...query,records,fetchedAt:failed.length===codes.length&&codes.length?(same?previous.fetchedAt:null):new Date().toISOString(),loading:false,issue:issue||null})
      if(process.argv.includes('--inspect-home'))console.log('AMS_MODULE_ATTENDANCE',JSON.stringify({view:target,courses:codes.length,records:records.length,failed:failed.length,statuses:records.map(r=>r.attendance)}))
    }catch(error){
      if(valid()){
        publish({...query,records:cached,fetchedAt:same?previous.fetchedAt:null,loading:false,issue:error instanceof AmsError?error.message:'Module 单节考勤读取失败，请重试。'})
        if (error instanceof AmsError && error.kind === 'auth') this.expire()
      }
    }
  }

  async loadScheduleAttendance(input:unknown,ebridge:EbridgeState):Promise<void> {
    const date=moduleAttendanceQuerySchema.shape.date.parse(input)
    if(!amsRelativeDays().some(day=>day.date===date))throw new AmsError('schema','请选择今天、昨天或明天。')
    if(!this.token)throw new AmsError('auth','请先连接 AMS 后再读取签到记录。')
    const day=ebridgeTimetableForDate(ebridge,date)
    if(!day.known||!ebridge.timetableTerm)throw new AmsError('schema',day.message??'请先刷新 eBridge Timetable。')
    const term={academicYear:ebridge.timetableTerm.year,semester:`SEM${ebridge.timetableTerm.semester}`}
    const moduleCodes=[...new Set(day.rows.map(session=>session.code))].sort()
    const home=attendanceForDay(this.state,day,ebridge.timetableTerm)
    if(home&&home===this.state.moduleAttendance&&!home.loading&&!home.issue&&home.fetchedAt&&home.fetchedAt>=(this.state.fetchedAt??'')){
      this.update({scheduleAttendance:{...this.state.scheduleAttendance,[date]:{...structuredClone(home),moduleCodes}}})
      return
    }
    await this.loadModuleAttendance({date,term,moduleCodes},'schedule')
  }

  async openSource(): Promise<void> {
    if (this.cleanup.required) await this.cleanup.clear()
    if (schoolLoginAction(this.state.phase)) return this.showLogin()
    if (this.token && this.state.phase === 'connected') { await this.openSourceWindow(AMS_SOURCE); return }
    this.beginLogin(true, AMS_SOURCE)
  }
  async openModuleSource(): Promise<void> {
    if (this.cleanup.required) await this.cleanup.clear()
    if (schoolLoginAction(this.state.phase)) return this.showLogin()
    if (this.token && this.state.phase === 'connected') { await this.openSourceWindow(AMS_MODULE_SOURCE); return }
    this.beginLogin(true, AMS_MODULE_SOURCE)
  }
  private async openSourceWindow(url: string): Promise<void> {
    if (this.disposed || !isSchoolUrl(url)) return
    const viewer = new BrowserWindow({
      title: t('西浦官方页面 · AMS'), width: 1180, height: 800, minWidth: 800, show: true,
      autoHideMenuBar: true,
      webPreferences: { session: this.school, nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false }
    })
    this.sourceWindows.add(viewer)
    viewer.once('closed', () => { this.sourceWindows.delete(viewer) })
    viewer.webContents.setWindowOpenHandler(({ url: next }) => { if (isSchoolUrl(next)) void viewer.loadURL(next).catch(() => {}); return { action: 'deny' } })
    viewer.webContents.on('will-navigate', (event, next) => { if (!isSchoolUrl(next)) event.preventDefault() })
    viewer.webContents.on('will-redirect', (event, next) => { if (!isSchoolUrl(next)) event.preventDefault() })
    showSchoolLoginWindow(viewer)
    await viewer.loadURL(url).catch(error => { if (!isAbortedNavigation(error)) throw error })
  }
  private closeSourceWindows(): void {
    for (const viewer of this.sourceWindows) if (!viewer.isDestroyed()) viewer.destroy()
    this.sourceWindows.clear()
  }

  async clearSession(): Promise<void> {
    this.generation++
    this.credentialGeneration++
    this.authenticating = false
    this.stopWatch()
    this.pending = null
    this.token = ''
    this.currentTerm = null
    this.selectedTerm = null
    this.login?.destroy()
    this.login = null
    this.closeSourceWindows()
    this.state = initialState()
    this.scheduleAttendanceGeneration.clear()
    this.update({ message: 'AMS 会话和课表已清除；学校账号仍由首页统一管理。' })
    await this.cleanup.clear()
  }

  dispose(): void {
    this.disposed = true
    this.generation++
    this.credentialGeneration++
    this.authenticating = false
    this.stopWatch()
    this.token = ''
    this.login?.destroy()
    this.login = null
    this.closeSourceWindows()
  }
}
