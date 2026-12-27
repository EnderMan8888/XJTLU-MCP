import { academicLabel } from '../../shared/i18n/academic'
import { english, count, msg, t } from '../../shared/i18n'
import { useState } from 'react'
import { compareExams, type EbridgeBridge, type EbridgeExam, type EbridgeState, type EbridgeView } from '../../shared/ebridge'
import { phases, updatedAt } from './presentation'
import { EbridgeGradesPage } from './EbridgeGradesPage'
import { SchoolLoginActions } from './SchoolLoginActions'
const weekdays: Record<string,string> = {MON:'星期一',TUE:'星期二',WED:'星期三',THU:'星期四',FRI:'星期五',SAT:'星期六',SUN:'星期日'}
function examDateLabel(exam: EbridgeExam): string {
  if (english() && exam.dateKey && /\p{Script=Han}/u.test(exam.date)) {
    return new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Shanghai', dateStyle:'medium'}).format(new Date(exam.dateKey))
  }
  return exam.date || t('待公布')
}
const dayLabel = (day: string): string => academicLabel(weekdays[day.slice(0,3).toUpperCase()] || day)
const views: {key:EbridgeView; label:string; heading:string; source:string}[] = [
  {key:'courses',label:'课程信息',heading:'我的课程',source:'课程信息'},
  {key:'timetable',label:'Timetables',heading:'我的课表',source:'Timetables'},
  {key:'exams',label:'考试安排',heading:'我的考试安排',source:'Timetables · 个人考试安排'},
  {key:'grades',label:'成绩查询',heading:'成绩查询',source:'Academic Records'}
]

export function EbridgePage({state, api, action, run, autoRelogin, onAccount, initialView}: {state:EbridgeState; api:EbridgeBridge; action:boolean; autoRelogin:boolean; run:(operation:()=>Promise<void>)=>Promise<void>; onAccount:()=>void; initialView:EbridgeView}): React.JSX.Element {
  const [view, setView] = useState<EbridgeView>(initialView)
  const [search, setSearch] = useState('')
  const [date, setDate] = useState('')
  const [examDate, setExamDate] = useState('')
  const [semester, setSemester] = useState('')
  const [confirm, setConfirm] = useState(false)
  const busy = action || state.phase === 'authenticating' || state.phase === 'loading' || state.grades.loading
  const canReadGrades = state.phase === 'connected' || autoRelogin && state.phase === 'expired'
  const query = search.trim().toLowerCase()
  const semesters = [...new Set(state.courses.map(c => c.semester).filter(Boolean))]
  const activeSemester = semesters.includes(semester) ? semester : ''
  const courses = state.courses.filter(c => (!activeSemester || c.semester === activeSemester) && `${c.code} ${c.title}`.toLowerCase().includes(query))
  const dates = [...new Set(state.timetable.map(s => s.date))]
  const activeDate = dates.includes(date) ? date : dates[0]
  const entries = state.timetable.filter(s => s.date === activeDate && `${s.code} ${s.title} ${s.room}`.toLowerCase().includes(query))
  const ordered = [...state.exams].sort(compareExams)
  const examDates = new Map(ordered.filter(e => e.date).map(e => [e.date,examDateLabel(e)]))
  const activeExamDate = examDates.has(examDate) ? examDate : ''
  const exams = ordered.filter(e => (!activeExamDate || e.date === activeExamDate) && `${e.code} ${e.title} ${e.room} ${e.seat} ${e.area} ${e.entrance}`.toLowerCase().includes(query))
  const fetched = {courses:state.coursesAt,timetable:state.timetableAt,exams:state.examsAt,grades:state.grades.componentsAt ?? state.grades.recordsAt}[view]
  const current = views.find(v => v.key === view)!
  return <>
    <div className="heading"><div><div className="eyebrow">EBRIDGE · ACADEMIC INFORMATION</div><h1>{t('课程、课表、考试与成绩')}</h1><p>{t('从 eBridge 读取教务信息，使用首页统一保存的学校账号。')}</p></div><div className="ams-icon">eB</div></div>
    <section className="connection card"><div className="connection-top"><div><span className={`status status-${state.phase}`}><span />{msg(phases[state.phase])}</span><h2>{t('eBridge 连接')}</h2><p>{msg(state.message)}</p></div><div className="actions">
      <SchoolLoginActions phase={state.phase} disabled={!api || busy} onManual={() => void run(api.showLogin)} onRetry={() => void run(api.connect)}>
        <button disabled={!api || busy} onClick={() => state.phase === 'credentials-required' ? onAccount() : void run(api.connect)}>{state.phase === 'credentials-required' ? t('设置学校账号') : state.phase === 'connected' ? t('重新连接') : t('连接 eBridge')}</button>
        {(view !== 'grades' || canReadGrades) && <button className="primary" disabled={!api || busy} onClick={() => void run(() => view === 'grades' ? api.loadGrades() : api.refresh())}>{busy ? t('正在读取…') : view === 'grades' ? t('查询 / 刷新成绩') : t('刷新教务信息')}</button>}
      </SchoolLoginActions>
    </div></div><div className="connection-bottom"><span>{t('◈ 首页统一管理账号')}</span><span>{t('◈ 学校原始教务信息与成绩')}</span></div></section>
    <section className="card ebridge-cache-setting" aria-labelledby="ebridge-cache-title">
      <label id="ebridge-cache-title">
        <input type="checkbox" checked={state.localCache.enabled} disabled={!api || action} aria-describedby="ebridge-cache-description" onChange={event => {
          const enabled = event.target.checked
          void run(() => api.setLocalCache(enabled))
        }} />
        <strong>{t('在本机保存课表、课程列表和考试安排')}</strong>
      </label>
      <p id="ebridge-cache-description">{t('开启后，下次启动可先查看上次读取的结果。关闭后清除本地副本。')}</p>
      {state.localCache.issue && <div className="notice" role="status">{msg(state.localCache.issue)}</div>}
    </section>
    <div className="view-tabs" role="group" aria-label={t('eBridge 信息视图')}>{views.map(v => <button key={v.key} className={view === v.key ? 'active' : ''} aria-pressed={view === v.key} onClick={() => {setView(v.key); setSearch(''); if (v.key === 'grades' && canReadGrades && !state.grades.componentsAt && !state.grades.recordsAt && !state.issues.grades && !busy) void run(() => api.loadGrades())}}>{msg(v.label)}</button>)}</div>
    {view === 'grades' && <EbridgeGradesPage canRead={canReadGrades} data={state.grades} phase={state.phase} api={api} busy={busy} run={run} />}
    {view !== 'grades' && <>
    {state.localCache.restored.includes(view) && <div className="notice" role="status">{t('正在显示本地缓存，最近一次读取于')} {updatedAt(fetched)}{t('。')}</div>}
    {state.issues[view] && <div className="notice" role="status">{msg(state.issues[view])}{fetched && t(' 以下保留上次读取的数据。')}</div>}
    <div className="section-heading"><div><h2>{msg(current.heading)}</h2><span>{view === 'courses' ? (english() ? count(state.courses.length, 'module') : `${state.courses.length} 门课程`) : view === 'timetable' ? (english() ? `${count(state.timetable.length, 'class', 'classes')} · Repeats by teaching week` : `${state.timetable.length} 条上课安排 · 按教学周重复`) : (english() ? `${count(state.exams.length, 'exam')} · Beijing time (UTC+8)` : `${state.exams.length} 场考试 · 时间 UTC+8（北京时间）`)}</span></div><button className="text-button" disabled={!api || busy} onClick={() => void run(() => api.openSource(view))}>{t('打开学校原页 ↗')}</button></div>
    <section className="schedule card"><div className="module-filters">{view === 'courses' && !!semesters.length && <label>{t('学期')}<select value={activeSemester} onChange={e => setSemester(e.target.value)}><option value="">{t('全部学期')}</option>{semesters.map(s => <option key={s} value={s}>{academicLabel(s)}</option>)}</select></label>}{view === 'timetable' && !!dates.length && <label>{t('教学日')}<select value={activeDate} onChange={e => setDate(e.target.value)}>{dates.map(d=><option key={d} value={d}>{dayLabel(d)}</option>)}</select></label>}{view === 'exams' && !!examDates.size && <label>{t('考试日期')}<select value={activeExamDate} onChange={e => setExamDate(e.target.value)}><option value="">{t('全部日期')}</option>{[...examDates].map(([d,label]) => <option key={d} value={d}>{label}</option>)}</select></label>}<label className="course-search">{view === 'exams' ? t('查找考试') : t('查找课程')}<input value={search} onChange={e => setSearch(e.target.value)} placeholder={view === 'exams' ? t('课程代码、名称、考场或座位号') : t('课程代码、名称')} /></label></div>
      {view === 'exams' && <ExamSchedule fetched={fetched} exams={exams} filtered={!!query || !!activeExamDate} issue={state.issues.exams} />}
      {view !== 'exams' && <>
      {!fetched ? <div className="empty"><div className="empty-icon">▤</div><h3>{t('等待 eBridge 数据')}</h3><p>{t('连接后读取学校的课程与课表信息。')}</p></div> : view === 'courses' ? !courses.length ? <div className="empty"><h3>{query || semester ? t('没有匹配的课程') : t('学校当前未返回课程')}</h3></div> : <div className="table-scroll"><table><thead><tr><th>{t('课程代码')}</th><th>{t('课程名称')}</th><th>{t('学年 / 学期')}</th><th>{t('学分 / 类型')}</th></tr></thead><tbody>{courses.map((c,i)=><tr key={`${c.code}:${c.year}:${c.semester}:${i}`}><td className="module-code"><strong>{c.code}</strong></td><td><strong>{c.title}</strong></td><td>{c.year || '—'}<small>{academicLabel(c.semester)}</small></td><td>{c.credits || '—'}<small>{academicLabel(c.status)}</small></td></tr>)}</tbody></table></div> : !entries.length ? <div className="empty"><h3>{query ? t('没有匹配的课程') : t('学校当前未返回课表')}</h3></div> : <div className="table-scroll"><table><thead><tr><th>{t('时间 / 星期')}</th><th>{t('课程')}</th><th>{t('地点 / 周次')}</th><th>{t('类型 / 教师')}</th></tr></thead><tbody>{entries.map(s=><tr key={s.id}><td><strong>{s.time}</strong><small>{msg(weekdays[s.date]) || s.date}</small></td><td><strong>{s.title}</strong><small>{s.code} · {s.group}</small></td><td>{s.room || '—'}<small>{s.weeks ? (english() ? `Weeks ${s.weeks}` : `第 ${s.weeks} 周`) : t('周次未提供')}</small></td><td>{academicLabel(s.type) || '—'}<small>{s.staff}</small></td></tr>)}</tbody></table></div>}
      </>}
      <div className="schedule-footer"><span>{t('来源：eBridge')} {msg(current.source)}</span><span>{t('读取时间：')}{updatedAt(fetched)}</span></div>
    </section>
    </>}
    <footer className="page-footer"><p>{view === 'grades' ? t('分项成绩与课程总评分别来自学校对应页面；刷新失败时保留上次结果。') : view === 'exams' ? t('入场时间和开考时间分别展示，均使用学校标注的 UTC+8（北京时间）。') : view === 'timetable' ? t('课表按星期与教学周展示；时间采用学校页面已预留课间移动时间的数值。') : t('课程信息使用学校页面提供的学年与学期。')}</p><button className="text-button" disabled={!api || busy} onClick={() => setConfirm(true)}>{t('断开 eBridge')}</button></footer>
    {confirm && <div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-labelledby="ebridge-disconnect"><h2 id="ebridge-disconnect">{t('断开 eBridge？')}</h2><p>{t('清除 eBridge 的会话与页面数据，首页保存的学校账号保留。')}{state.localCache.enabled && t(' 断开后也会关闭并清除本地缓存。')}</p><div className="actions"><button onClick={() => setConfirm(false)}>{t('取消')}</button><button className="primary" onClick={() => {setConfirm(false); void run(() => api.disconnect())}}>{t('断开 eBridge')}</button></div></div></div>}
  </>
}

function ExamSchedule({fetched,exams,filtered,issue}: {fetched:string|null; exams:EbridgeExam[]; filtered:boolean; issue:string|null}): React.JSX.Element {
  if (!fetched) return <div className="empty"><div className="empty-icon">▤</div><h3>{issue?t('考试安排暂未读取成功'):t('等待考试安排')}</h3><p>{issue?t('请点击“刷新教务信息”重新读取考试总览。'):t('连接后从学校 Timetables 总览读取个人考试表。')}</p></div>
  if (!exams.length) return <div className="empty"><h3>{filtered ? t('没有匹配的考试') : t('学校当前没有返回考试安排')}</h3>{!filtered && <p>{t('可通过“打开学校原页”查看最新发布情况。')}</p>}</div>
  return <div className="table-scroll"><table className="exam-table">
    <thead><tr><th>{t('考试日期')}</th><th>{t('课程')}</th><th>{t('开考 / 入场时间')}</th><th>{t('考试时长')}</th><th>{t('考场 / 校区')}</th><th>{t('座位 / 入口')}</th></tr></thead>
    <tbody>{exams.map(e => <tr key={e.id}>
      <td><strong>{examDateLabel(e)}</strong><small>{dayLabel(e.day)}</small></td>
      <td className="exam-course"><strong>{e.code}</strong><small>{e.title || t('课程名称未提供')}</small></td>
      <td><strong>{e.startTime || t('待公布')}</strong><small>{t('入场：')}{e.admissionTime || t('未提供')}</small></td>
      <td>{e.duration || t('未提供')}</td><td>{e.room || t('待公布')}</td>
      <td><strong>{t('座位：')}{e.seat || t('待公布')}</strong>{e.area && <small>{t('区域：')}{e.area}</small>}{e.entrance && <small>{t('入口：')}{e.entrance}</small>}</td>
    </tr>)}</tbody>
  </table></div>
}
