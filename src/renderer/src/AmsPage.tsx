import { msg, t } from '../../shared/i18n'
import { useState } from 'react'
import type { AmsBridge, AmsState } from '../../shared/ams'
import type { EbridgeState } from '../../shared/ebridge'
import { phases } from './presentation'
import { ModulesView } from './ModulesView'
import { AmsSchedule } from './AmsSchedule'
import { SchoolLoginActions } from './SchoolLoginActions'


export function AmsPage({ state, ebridge, api, action, run, onAccount, refresh }: { state: AmsState; ebridge:EbridgeState; refresh:()=>Promise<void>; api: AmsBridge; action: boolean; run: (operation: () => Promise<void>) => Promise<void>; onAccount: () => void }): React.JSX.Element {
  const [view, setView] = useState<'modules' | 'schedule'>('modules')
  const [confirmClear, setConfirmClear] = useState(false)
  const busy = action || state.phase === 'loading' || state.phase === 'authenticating'
  const connect = (): void => {
    if (state.phase === 'credentials-required') onAccount()
    else void run(() => api.openLogin())
  }
  return <>
    <div className="heading"><div><div className="eyebrow">ATTENDANCE MANAGEMENT SYSTEM</div><h1>{t('课程与出勤，一处查看。')}</h1><p>{t('查看课程列表与签到率，按 Module 详情核对每节课的签到状态。')}</p></div><div className="ams-icon">AM<span>S</span></div></div>
    <section className="connection card"><div className="connection-top"><div><span className={`status status-${state.phase}`}><span />{msg(phases[state.phase])}</span><h2>{t('AMS 连接')}</h2><p>{msg(state.message)}</p></div><div className="actions">
      <SchoolLoginActions phase={state.phase} disabled={!api || busy} onManual={() => void run(api.showLogin)} onRetry={() => void run(api.openLogin)}>
        {state.phase !== 'connected' && <button disabled={!api || busy} onClick={connect}>{state.phase === 'credentials-required' ? t('设置学校账号') : t('连接 AMS')}</button>}
        <button className="primary" disabled={!api || busy} onClick={() => void run(refresh)}>{state.phase === 'loading' ? t('正在读取…') : t('刷新 AMS 数据')}<span>↗</span></button>
      </SchoolLoginActions>
    </div></div><div className="connection-bottom"><span>{t('◈ 首页统一管理账号')}</span><span>{t('◈ 自动登录与会话恢复')}</span><span>{t('◈ 学校接口直接读取')}</span></div></section>
    <div className="view-tabs" role="group" aria-label={t('AMS 信息视图')}><button className={view === 'modules' ? 'active' : ''} onClick={() => setView('modules')}>{t('课程与签到率')}</button><button className={view === 'schedule' ? 'active' : ''} onClick={() => setView('schedule')}>{t('近期课表')}</button></div>
    {view === 'modules' ? <ModulesView state={state} api={api} busy={busy} run={run} /> : <AmsSchedule state={state} ebridge={ebridge} api={api} busy={busy} run={run} />}
    <footer className="page-footer"><p>{t('签到率和单节考勤均使用学校 Module 记录，分别展示。')}</p><button className="text-button" disabled={!api || busy} onClick={() => setConfirmClear(true)}>{t('断开 AMS')}</button></footer>
    {confirmClear && <div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-labelledby="clear-title"><h2 id="clear-title">{t('断开 AMS 并清除本地会话？')}</h2><p>{t('将关闭 AMS 学校窗口，清除该服务的会话和内存数据。首页统一保存的学校账号会保留，之后可再次连接。')}</p><div className="actions"><button onClick={() => setConfirmClear(false)}>{t('取消')}</button><button className="primary" onClick={() => { setConfirmClear(false); void run(() => api.clearSession()) }}>{t('断开 AMS')}</button></div></div></div>}
  </>
}
