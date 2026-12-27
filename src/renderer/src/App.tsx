import { english, count, language, msg, setLanguage, t, type Language } from '../../shared/i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { version } from '../../../package.json'
import { initialState, schoolLoginAction, type AmsState } from '../../shared/ams'
import type { CredentialStatus } from '../../shared/credentials'
import { watchState } from './live-state'
import { CredentialPanel } from './CredentialPanel'
import { AmsPage } from './AmsPage'
import { phases } from './presentation'
import { initialEbridgeState, type EbridgeState } from '../../shared/ebridge'
import { EbridgePage } from './EbridgePage'
import { LibraryPage } from './LibraryPage'
import { TodayCourses } from './TodayCourses'
import { initialLibraryState,type LibraryState } from '../../shared/library'
import { McpPage } from './McpPage'
import { LmcPage } from './LmcPage'
import { MailPage } from './MailPage'
import { initialMailState } from '../../shared/mail'
import { initialLmcState, LMC_ASSIGNMENT_INTEGRITY_URL, type LmcState } from '../../shared/lmc'
import { AUTO_RELOGIN_SERVICES, type AutoReloginService, type AutoReloginSettings } from '../../shared/auto-relogin'

type Page = 'home' | 'account' | 'ams' | 'ebridge' | 'library' | 'lmc' | 'mail' | 'mcp'
const labels: Record<Page, string> = { home: '首页', account: '账号与设置', ams: 'AMS 出勤', ebridge: 'eBridge 教务', library:'图书馆座位', lmc: 'Learning Mall Core', mail: '西浦邮箱', mcp: 'Agent 连接' }
const navigation: Page[] = ['home', 'account', 'ams', 'ebridge', 'library', 'lmc', 'mail', 'mcp']
const icons: Record<Page, string> = { home: '⌂', account: '◈', ams: '▦', ebridge: '▤', library: '▥', lmc: '▣', mail: '✉', mcp: '↗' }

export function App(): React.JSX.Element {
  const [page, setPage] = useState<Page>('home')
  const [showExams, setShowExams] = useState(false)
  const pageScroll = useRef<HTMLDivElement>(null)
  const [ams, setAms] = useState<AmsState>(initialState)
  const [ebridge, setEbridge] = useState<EbridgeState>(initialEbridgeState)
  const [library,setLibrary]=useState<LibraryState>(initialLibraryState)
  const [lmc, setLmc] = useState<LmcState>(initialLmcState)
  const lmcSubmitConsent = useRef<HTMLDialogElement>(null)
  const [mail, setMail] = useState(initialMailState)
  const [confirmClearMail, setConfirmClearMail] = useState(false)
  const [mailArchiveNotice, setMailArchiveNotice] = useState('')
  const [account, setAccount] = useState<CredentialStatus | null>(null)
  const [autoRelogin, setAutoRelogin] = useState<AutoReloginSettings | null>(null)
  const [connectAllOnStartup, setConnectAllOnStartup] = useState<boolean | null>(null)
  const [savingStartup, setSavingStartup] = useState(false)
  const [startupNotice, setStartupNotice] = useState('')
  const [startupError, setStartupError] = useState('')
  const [savingRelogin, setSavingRelogin] = useState(false)
  const [reloginError, setReloginError] = useState('')
  const [action, setAction] = useState(false)
  const [error, setError] = useState('')
  const api = window.campus
  const [displayLanguage, setDisplayLanguage] = useState(language)
  const [savingLanguage, setSavingLanguage] = useState(false)
  useLayoutEffect(() => {
    document.documentElement.lang = displayLanguage
    document.title = t('XJTLU-MCP · 校园信息中心')
  }, [displayLanguage])

  const changeLanguage = async (next: Language): Promise<void> => {
    if (savingLanguage || next === displayLanguage) return
    setSavingLanguage(true)
    try {
      const saved = await api.settings.setLanguage(next)
      setLanguage(saved)
      setDisplayLanguage(saved)
    } catch { setError('设置保存失败，请重试。') }
    finally { setSavingLanguage(false) }
  }

  useEffect(() => {
    if (!api) { setError('请从 Electron 桌面应用打开此界面。'); return }
    let live = true
    const subscriptions = [
      watchState(api.ams.onState, api.ams.getState, setAms, () => setError('无法读取 AMS 状态。')),
      watchState(api.ebridge.onState, api.ebridge.getState, setEbridge, () => setError('无法读取 eBridge 状态。')),
      watchState(api.library.onState, api.library.getState, setLibrary, () => setError('无法读取图书馆状态。')),
      watchState(api.lmc.onState, api.lmc.getState, setLmc, () => setError('无法读取 LMC 状态。')),
      watchState(api.mail.onState, api.mail.getState, setMail, () => setError('无法读取邮箱状态。')),
      watchState(api.account.onChanged, api.account.getStatus, setAccount, () => setError('无法读取学校账号状态。'))
    ]
    void api.settings.getAutoRelogin().then((settings) => { if (live) setAutoRelogin(settings) })
      .catch(() => { if (live) setReloginError('无法读取自动重登设置。') })
    void api.settings.getConnectAllOnStartup().then((enabled) => { if (live) setConnectAllOnStartup(enabled) })
      .catch(() => { if (live) setStartupError('无法读取启动连接设置。') })
    return () => { live = false; subscriptions.forEach(stop => stop()) }
  }, [api])

  const run = async (operation: () => Promise<void>, failureMessage = '操作未能完成，请重试。'): Promise<void> => {
    setAction(true); setError('')
    try { await operation() } catch { setError(failureMessage) } finally { setAction(false) }
  }
  const navigate = (target: Page, exams = false): void => { setError(''); setShowExams(exams); setPage(target); pageScroll.current?.scrollTo(0, 0) }
  const saveAutoRelogin = async (service: AutoReloginService, enabled: boolean): Promise<void> => {
    setSavingRelogin(true)
    setReloginError('')
    try { setAutoRelogin(await api.settings.setAutoRelogin(service, enabled)) }
    catch { setReloginError('设置保存失败，请重试。') }
    finally { setSavingRelogin(false) }
  }
  const saveConnectAllOnStartup = async (enabled: boolean): Promise<void> => {
    setSavingStartup(true)
    setStartupError('')
    setStartupNotice('')
    try { setConnectAllOnStartup(await api.settings.setConnectAllOnStartup(enabled)) }
    catch { setStartupError('设置保存失败，请重试。') }
    finally { setSavingStartup(false) }
  }
  const modules = ams.moduleSnapshot
  const ebridgeSummary = [
    ebridge.coursesAt && (english() ? count(ebridge.courses.length, 'module') : `${ebridge.courses.length} 门课程`),
    ebridge.examsAt && (english() ? count(ebridge.exams.length, 'exam') : `${ebridge.exams.length} 场考试`)
  ].filter(Boolean).join(' · ')
  const lmcSummary = [
    lmc.coursesAt && (english() ? count(lmc.courses.length, 'course') : `${lmc.courses.length} 门课程`),
    lmc.unreadCount != null && (english() ? `${lmc.unreadCount} unread` : `${lmc.unreadCount} 条未读通知`)
  ].filter(Boolean).join(' · ')
  const schoolConnections = [
    { page: 'ams', name: 'AMS', state: ams, showLogin: api?.ams.showLogin, retry: api?.ams.openLogin },
    { page: 'ebridge', name: 'eBridge', state: ebridge, showLogin: api?.ebridge.showLogin, retry: api?.ebridge.connect },
    { page: 'library', name: t('图书馆'), state: library.booking, showLogin: api?.library.showLogin, retry: api?.library.connect },
    { page: 'lmc', name: 'LMC', state: lmc, showLogin: api?.lmc.showLogin, retry: api?.lmc.connect }
  ] as const

  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-icon">X</span><span>XJTLU<span className="brand-sub">CAMPUS CONNECTOR</span></span></div>
      <div className="nav-label">{t('校园工作台')}</div>
      <nav aria-label={t('主要功能')}>{navigation.map(item => <button type="button" key={item} className={`nav-item ${page === item ? '' : 'nav-secondary'}`} aria-current={page === item ? 'page' : undefined} onClick={() => navigate(item)}><span aria-hidden="true">{icons[item]}</span>{msg(labels[item])}{page === item && <span className="nav-dot" />}</button>)}
      </nav>
      <div className="sidebar-note"><span className="small-dot" /> {t('本机运行')}<div>{t('学校账号统一管理，服务独立连接。')}</div></div>
      <div className="version">XJTLU-MCP · v{version}</div>
    </aside>

    <main>
      <header className="topbar">
        <span>{t('校园工作台')} <span className="separator">/</span><strong>{msg(labels[page])}</strong></span>
        <label className="language-picker">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.4" ry="9.5"/><path d="M3 12h18"/></svg>
          <select aria-label={english() ? 'Language' : '语言 / Language'} value={displayLanguage} disabled={!api || savingLanguage}
            onChange={event => void changeLanguage(event.currentTarget.value === 'en' ? 'en' : 'zh-CN')}>
            <option value="zh-CN">{english() ? 'Chinese' : '简体中文'}</option>
            <option value="en">English</option>
          </select>
        </label>
      </header>
      <div className="page-scroll" ref={pageScroll}>
      <div className="content">
        {schoolConnections.map(({ page: modulePage, name, state, showLogin, retry }) => {
          const label = schoolLoginAction(state.phase)
          const needsVerification = state.phase === 'verification-required'
          if (!label || !needsVerification && page !== 'home') return null
          return <div key={modulePage} className="attention-banner" role="status">
            <div><strong>{msg(name)} · {needsVerification ? t('需要学校验证') : t('需要手动登录')}</strong><p>{msg(state.message)}</p></div>
            <div className="actions">
              <button className={needsVerification ? 'primary' : undefined} disabled={!showLogin || action} onClick={() => { if (showLogin) void run(showLogin) }}>{needsVerification ? t('打开学校验证窗口') : msg(label)}</button>
              {!needsVerification && <button className="primary" disabled={!retry || action} onClick={() => { if (retry) void run(retry) }}>{t('自动重试')}</button>}
            </div>
          </div>
        })}
        {page!=='library'&&library.agentBooking?.phase==='pending'&&<div className="attention-banner" role="status"><div><strong>{t('Agent 请求图书馆预约')}</strong><p>{t('请查看座位和时段，再决定是否提交。')}</p></div><button className="primary" onClick={()=>navigate('library')}>{t('查看预约请求')}</button></div>}
        {error && <div className="notice error" role="alert">{msg(error)}</div>}

        {page === 'home' && <>
          <div className="heading"><div><div className="eyebrow">YOUR CAMPUS, CONNECTED</div><h1>{t('校园信息，从这里连接。')}</h1><p>{t('统一管理学校账号，在一个工作台查看不同服务的信息。')}</p></div><div className="ams-icon">X</div></div>
          <TodayCourses ebridge={ebridge} ams={ams} busy={action||!api} onAccount={()=>navigate('account')}
            onRefresh={()=>void run(async()=>{await Promise.all([api.ebridge.refresh(),api.ams.refresh()])})}
            onRefreshExams={()=>void run(()=>api.ebridge.refresh())} onViewExams={()=>navigate('ebridge',true)}
            onRefreshCalendar={()=>void run(()=>api.ebridge.refreshCalendar())}/>
          <div className="home-section-title"><h2>{t('功能区')}</h2><span>{t('5 项学校服务')}</span></div>
          <div className="feature-grid">
            <button type="button" className="feature-card card" onClick={() => navigate('account')}><span className="feature-icon account-icon">◈</span><span className="feature-status">{account ? account.saved ? t('已保存学校账号') : t('尚未设置') : t('检查中')}</span><h2>{msg(labels.account)}</h2><p>{t('在本机加密保存学校账号，为已接入的服务提供自动登录。')}</p><span className="feature-link">{account?.username ? (english() ? `${account.username} · Manage account` : `${account.username} · 管理账号`) : t('设置学校账号')} <span>↗</span></span></button>
            <button type="button" className="feature-card card" onClick={() => navigate('ams')}><span className="feature-icon">▦</span><span className={`feature-status ${ams.phase === 'connected' ? 'green' : ''}`}>{msg(phases[ams.phase])}</span><h2>{t('AMS 出勤')}</h2><p>{t('查看 Module 课程列表、每门课的签到率，以及近期课表。')}</p><span className="feature-link">{modules ? (english() ? `${count(modules.modules.length, 'module')} · ${modules.term.academicYear} ${modules.term.semester}` : `${modules.modules.length} 门课程 · ${modules.term.academicYear} ${modules.term.semester}`) : t('进入 AMS')} <span>↗</span></span></button>
            <button type="button" className="feature-card card" onClick={() => navigate('ebridge')}><span className="feature-icon">▤</span><span className={`feature-status ${ebridge.phase === 'connected' ? 'green' : ''}`}>{msg(phases[ebridge.phase])}</span><h2>{t('eBridge 教务')}</h2><p>{t('查看课程、课表、考试安排与学校公布的成绩。')}</p><span className="feature-link">{ebridgeSummary || t('进入 eBridge')} <span>↗</span></span></button>
            <button type="button" className="feature-card card" onClick={()=>navigate('library')}><span className="feature-icon library-icon">▥</span><span className={`feature-status ${library.booking.phase==='connected'?'green':''}`}>{msg(phases[library.booking.phase])}</span><h2>{t('图书馆座位')}</h2><p>{t('选择具体座位和时段，确认后提交图书馆预约。')}</p><span className="feature-link">{library.fetchedAt?(english() ? `${count(library.floors.length, 'floor')} · Book a seat` : `${library.floors.length} 个楼层 · 选座预约`):t('进入图书馆')}<span>↗</span></span></button>
            <button type="button" className="feature-card card" onClick={() => navigate('lmc')}><span className="feature-icon lmc-icon">▣</span><span className={`feature-status ${lmc.phase === 'connected' ? 'green' : ''}`}>{msg(phases[lmc.phase])}</span><h2>Learning Mall Core</h2><p>{t('查看 Module 课程资料、下载原文件，并读取学校通知。')}</p><span className="feature-link">{lmcSummary || t('进入 Learning Mall')}<span>↗</span></span></button>
            <button type="button" className="feature-card card" onClick={() => navigate('mail')}><span className="feature-icon" aria-hidden="true">✉</span><span className={`feature-status ${mail.phase === 'connected' ? 'green' : ''}`}>{msg(phases[mail.phase])}</span><h2>{t('西浦邮箱')}</h2><p>{mail.phase === 'connected' ? t('阅读收件箱与已发送邮件，管理发信权限。') : t('登录 Outlook，连接邮件列表、正文和发送工具。')}</p><span className="feature-link">{t('进入西浦邮箱')}<span aria-hidden="true">↗</span></span></button>
          </div>
          <div className="home-footnote">{t('保存账号后，程序会尝试自动登录。登录失败时可选择手动登录或自动重试，学校要求验证时会打开官方窗口。')}</div>
        </>}

        {page === 'account' && <>
          <div className="heading"><div><div className="eyebrow">CAMPUS ACCOUNT</div><h1>{msg(labels.account)}</h1><p>{t('学校账号在这里统一管理，AMS 等服务按需使用。')}</p></div><div className="ams-icon">◈</div></div>
          <section className="card account-card" aria-labelledby="school-account-heading">
            <div className="account-intro">
              <h2 id="school-account-heading">{t('学校统一认证账号')}</h2>
              <p>{t('账号密码使用 Windows 的加密能力保存在本机，供程序在学校官方页面自动登录。')}</p>
            </div>
            <CredentialPanel api={api?.account} status={account} onStatus={setAccount} disabled={action} onError={setError} />
          </section>
          <section className="card account-card" aria-labelledby="startup-connect-heading">
            <div className="account-intro">
              <h2 id="startup-connect-heading">{t('启动连接')}</h2>
              <p>{t('开启后，打开应用时自动连接 AMS、eBridge、图书馆、Learning Mall Core 和西浦邮箱；关闭时启动不自动连接任何服务。')}</p>
            </div>
            <label className="account-toggle-row">
              <span className="account-setting-text">{t('打开应用时自动连接全部服务')}<small>{t('需要学校验证码或二次验证时，仍会在官方窗口提示你完成。')}</small></span>
              <input type="checkbox" role="switch" checked={connectAllOnStartup ?? false}
                disabled={connectAllOnStartup === null || savingStartup} onChange={event => void saveConnectAllOnStartup(event.target.checked)} />
            </label>
            <div className="account-archive-action">
              <span role="status">{msg(startupNotice)}</span>
              <button type="button" disabled={!api || action} onClick={() => {
                if (api) void run(async () => {
                  setStartupError('')
                  await api.settings.connectAll()
                  setStartupNotice('已开始连接并刷新全部服务。')
                }, '刷新全部连接失败，请重试。')
              }}>{t('立即连接全部服务')}</button>
            </div>
            {startupError && <div className="notice error" role="alert">{msg(startupError)}</div>}
          </section>
          <section className="card account-card" aria-labelledby="auto-relogin-heading">
            <div className="account-intro">
              <h2 id="auto-relogin-heading">{t('会话过期后自动重登')}</h2>
              <p>{t('开启后，需要在线读取时会用已保存的学校账号恢复连接。普通课表查询仍优先读取缓存。')}</p>
            </div>
            {AUTO_RELOGIN_SERVICES.map(service => <label key={service} className="account-toggle-row">
              <span>{msg(labels[service])}</span>
              <input type="checkbox" role="switch" checked={autoRelogin?.[service] ?? false}
                disabled={!autoRelogin || savingRelogin} onChange={event => void saveAutoRelogin(service, event.target.checked)} />
            </label>)}
            {reloginError && <div className="notice error" role="alert">{msg(reloginError)}</div>}
          </section>
          <section className="card account-card" aria-labelledby="agent-actions">
            <div className="account-intro"><h2 id="agent-actions">{t('Agent 操作权限')}</h2></div>
            <label className="account-toggle-row">
              <span className="account-setting-text">{t('允许 Agent 发送邮件')}<small>{t('重启应用、退出邮箱或邮箱会话过期后关闭。')}</small></span>
              <input type="checkbox" role="switch" checked={mail.sendEnabled} disabled={!api || action || !mail.sendEnabled && mail.phase !== 'connected'}
                onChange={event => { const enabled = event.currentTarget.checked; if (api) void run(async () => { await api.mail.setSendEnabled(enabled) }, '无法更改邮件发送设置。') }} />
            </label>
            <label className="account-toggle-row">
              <span className="account-setting-text">{t('允许 Agent 提交 LMC 作业')}<small>{t('仅在你明确要求时提交。断开 LMC、切换账号或重启应用后需重新授权。')}</small></span>
              <input type="checkbox" role="switch" checked={lmc.submitEnabled} disabled={!api || action || !lmc.submitEnabled && lmc.phase !== 'connected'}
                onChange={event => {
                  if (event.currentTarget.checked) lmcSubmitConsent.current?.showModal()
                  else if (api) void run(() => api.lmc.setSubmitEnabled(false), '无法更改作业提交设置。')
                }} />
            </label>
          </section>
          <section className="card account-card" aria-labelledby="mail-settings">
            <div className="account-intro"><h2 id="mail-settings">{t('西浦邮箱')}</h2></div>
            <label className="account-toggle-row">
              <span className="account-setting-text">{t('在本机存储历史邮件')}<small>{t('加密保存浏览过的邮件列表和打开过的正文。')}</small></span>
              <input type="checkbox" role="switch" checked={mail.archive.enabled} disabled={!api || action}
                onChange={event => {
                  const enabled = event.currentTarget.checked
                  setMailArchiveNotice('')
                  if (api) void run(async () => { await api.mail.setArchiveEnabled(enabled) }, '无法更改本机邮件存储设置。')
                }} />
            </label>
            <div className="account-archive-action">
              <span role="status">{msg(mailArchiveNotice)}</span>
              <button type="button" disabled={!api || action} onClick={() => setConfirmClearMail(true)}>{t('清空已存邮件')}</button>
            </div>
            {mail.archive.issue && <div className="notice error" role="alert">{msg(mail.archive.issue)}</div>}
            {confirmClearMail && <div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-labelledby="mail-clear-title">
              <h2 id="mail-clear-title">{t('清空本机存储的邮件？')}</h2>
              <p>{t('将删除工作台存储的所有邮箱历史和正文。原邮件仍可在学校邮箱中查看。')}</p>
              <div className="actions">
                <button type="button" disabled={action} onClick={() => setConfirmClearMail(false)}>{t('取消')}</button>
                <button type="button" className="primary" disabled={action} onClick={() => {
                  if (api) void run(async () => {
                    await api.mail.clearArchive()
                    setConfirmClearMail(false)
                    setMailArchiveNotice('已清空本机存储的邮件。')
                  }, '清空本机邮件失败，请重试。')
                }}>{action ? t('正在清空…') : t('确认清空')}</button>
              </div>
            </div></div>}
          </section>
          <div className="account-explanation"><h2>{t('自动登录怎样工作')}</h2><ol><li>{t('优先恢复仍有效的学校会话。')}</li><li>{t('需要重新登录时，程序填写已保存的账号密码并点击学校的登录按钮。')}</li><li>{t('自动登录失败后，可在对应模块选择「手动登录」或「自动重试」。')}</li><li>{t('遇到验证码、二次验证或页面确认时，打开官方窗口提醒你完成。')}</li></ol><p>{t('可以随时更新或删除保存的信息。断开某个服务不会删除这里的学校账号。')}</p></div>
        </>}

        {page === 'ams' && <AmsPage state={ams} ebridge={ebridge} refresh={async()=>{await Promise.all([api.ams.refresh(),api.ebridge.refresh()])}} api={api?.ams} action={action} run={run} onAccount={() => navigate('account')} />}
        {page === 'ebridge' && <EbridgePage initialView={showExams?'exams':'courses'} state={ebridge} api={api?.ebridge} action={action} run={run} autoRelogin={autoRelogin?.ebridge ?? false} onAccount={() => navigate('account')} />}
        {page==='library'&&<LibraryPage state={library} api={api?.library} autoRelogin={autoRelogin?.library ?? false} onAccount={()=>navigate('account')}/>}
        {page === 'mcp' && <McpPage api={api?.mcp} />}
        {page === 'mail' && <MailPage state={mail} api={api?.mail} />}
        {page === 'lmc' && <LmcPage state={lmc} api={api?.lmc} autoRelogin={autoRelogin?.lmc ?? false} onAccount={() => navigate('account')} />}
      </div>
      </div>
    </main>
    <dialog ref={lmcSubmitConsent} className="modal agent-submit-dialog" aria-labelledby="lmc-submit-consent-title" aria-describedby="lmc-submit-consent-description">
      <h2 id="lmc-submit-consent-title">{t('允许 Agent 提交 LMC 作业')}</h2>
      <p id="lmc-submit-consent-description">{t('开启后，Agent 可在你明确要求提交时勾选学校的提交声明并提交作业。开启此选项即表示我已阅读、理解并同意遵守')}<a href={LMC_ASSIGNMENT_INTEGRITY_URL} onClick={event => {
        event.preventDefault()
        if (api) void run(() => api.lmc.openAssignmentIntegrityRequirements(), '无法打开学校的学术诚信要求。')
      }}>{t('学校关于考试考核学术诚信的相关要求')}</a>{t('。')}</p>
      <div className="actions">
        <button type="button" autoFocus onClick={() => lmcSubmitConsent.current?.close()}>{t('暂不开启')}</button>
        <button type="button" className="primary" disabled={!api || action || lmc.phase !== 'connected'} onClick={() => {
          lmcSubmitConsent.current?.close()
          if (api) void run(() => api.lmc.setSubmitEnabled(true), '无法开启作业提交权限。')
        }}>{t('同意并开启')}</button>
      </div>
    </dialog>
  </div>
}
