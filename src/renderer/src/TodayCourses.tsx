import { academicLabel } from '../../shared/i18n/academic'
import { english, msg, t, locale } from '../../shared/i18n'
import { useCampusClock } from './useCampusClock'
import type {AmsState} from '../../shared/ams'
import {moduleAttendanceLabels as attendance} from '../../shared/module-attendance'
import type {EbridgeState} from '../../shared/ebridge'
import {todayCourses} from '../../shared/today-courses'
import {todayExams} from '../../shared/today-exams'
import {calendarOn} from '../../shared/academic-calendar'
import {ExamPanel} from './TodayExams'
import {updatedAt} from './presentation'

interface TodayProps {
  ebridge: EbridgeState
  ams: AmsState
  busy: boolean
  onRefresh: () => void
  onAccount: () => void
  onRefreshExams: () => void
  onViewExams: () => void
  onRefreshCalendar: () => void
}

export function TodayCourses({ebridge,ams,busy,onRefresh,onAccount,onRefreshExams,onViewExams,onRefreshCalendar}:TodayProps):React.JSX.Element {
  const now=useCampusClock()
  const today=todayCourses(ebridge,ams,now)
  const exams=todayExams(ebridge,now)
  const calendar=calendarOn(today.date,ebridge.calendar.years)
  const connecting=busy||today.snapshot?.loading||[ebridge.phase,ams.phase].some(p=>p==='authenticating'||p==='loading')
  const dateLabel=new Intl.DateTimeFormat(locale(),{timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'long'}).format(new Date(now))
  const credentials=ebridge.phase==='credentials-required'||ams.phase==='credentials-required'
  return <div className="today-agenda">
    {exams.visible && <ExamPanel state={ebridge} exams={exams} dateLabel={dateLabel} busy={busy} onAccount={onAccount} onRefresh={onRefreshExams} onViewAll={onViewExams}/>}
    {(!exams.examWeek || today.rows.length > 0 || !!today.week) && <section className="today-section" aria-labelledby="today-heading">
    <div className="section-heading"><div><h2 id="today-heading">{t('今天的课程')}</h2><span>{dateLabel}{today.week?(english() ? ` · Teaching week ${today.week}` : ` · 第 ${today.week} 教学周`):''} {t('· 北京时间')}</span></div><button className="primary" disabled={connecting} onClick={credentials?onAccount:onRefresh}>{credentials?t('设置学校账号'):connecting?t('正在读取…'):t('刷新今日课程')}</button></div>
    {ebridge.issues.timetable&&<div className="notice" role="status">{msg(ebridge.issues.timetable)}{ebridge.timetableAt&&t(' 以下保留上次读取的 eBridge 课表。')}</div>}
    {today.snapshot?.issue&&<div className="notice" role="status">{msg(today.snapshot.issue)}{today.snapshot.fetchedAt&&t(' 读取失败的课程保留上次核对结果。')}</div>}
    {ebridge.timetableAt&&today.message&&<div className="notice" role="status">{msg(today.message)}</div>}
    <section className="schedule card">
      {!ebridge.timetableAt?<div className="empty today-empty"><h3>{ebridge.phase==='error'?t('今日课程读取失败'):t('等待读取今天的课程')}</h3><p>{ebridge.phase==='error'?msg(ebridge.message):t('自动连接 eBridge 后显示课程，AMS Module 提供单节签到记录。')}</p></div>
        :!today.known&&!today.rows.length?<div className="empty today-empty"><h3>{t('暂时无法确认今天的课程')}</h3><p>{t('可进入 eBridge 查看原始课表。')}</p></div>
        :!today.rows.length?<div className="empty today-empty"><h3>{today.message?.includes('无法识别')?t('暂时无法确认今天的课程'):t('今天没有课程安排')}</h3><p>{t('依据 eBridge 课表与学校教学周。')}</p></div>
        :<div className="table-scroll"><table><thead><tr><th>{t('时间')}</th><th>{t('课程 · eBridge')}</th><th>{t('教室 / 类型')}</th><th>{t('签到状态 · AMS Module')}</th></tr></thead><tbody>{today.rows.map(course=><tr key={course.id}>
          <td><strong>{course.time}</strong></td><td><strong>{course.title}</strong><small>{course.code}{course.group&&` · ${course.group}`}</small></td>
          <td><strong>{course.room||t('教室未提供')}</strong><small>{academicLabel(course.type)||t('类型未提供')}</small></td>
          <td><span className={`attendance attendance-${course.attendance}`} title={course.attendance==='unmatched'?t('Module 中没有唯一匹配的同日、同课程、同上课时间记录。'):msg(course.statusName)||undefined}>{course.attendance==='unavailable'&&today.snapshot?.loading?t('正在核对…'):course.attendance==='unavailable'&&today.snapshot?.issue?t('暂不可用'):msg(attendance[course.attendance])}</span>{course.signTime&&<small>{t('签到：')}{course.signTime}</small>}</td>
        </tr>)}</tbody></table></div>}
      <div className="schedule-footer"><span>{t('eBridge 课表')}{ebridge.localCache.restored.includes('timetable') ? t('（本地缓存）') : ''}{t('：')}{updatedAt(ebridge.timetableAt)}</span><span>{t('Module 核对：')}{updatedAt(today.snapshot?.fetchedAt??null)}</span></div>
    </section>
  </section>}
    <div className="calendar-status" title={t('官网校历每天自动更新，无需登录。')}>
      <span>{t('西浦官网 · 学生校历')} {calendar?.year} · {calendar ? updatedAt(calendar.fetchedAt) : ebridge.calendar.loading ? t('正在读取…') : t('校历尚未就绪')}</span>
      <button className="text-button" disabled={ebridge.calendar.loading || busy} onClick={onRefreshCalendar}>
        {ebridge.calendar.loading ? t('正在读取…') : t('刷新校历')}
      </button>
    </div>
    {ebridge.calendar.issue && <div className="notice" role="status">{msg(ebridge.calendar.issue)}</div>}
  </div>
}
