import type { EbridgeState } from '../../shared/ebridge'
import type { TodayExams } from '../../shared/today-exams'
import { msg, t } from '../../shared/i18n'
import { updatedAt } from './presentation'

interface ExamPanelProps {
  state: EbridgeState
  exams: TodayExams
  dateLabel: string
  busy: boolean
  onAccount: () => void
  onRefresh: () => void
  onViewAll: () => void
}

export function ExamPanel({ state, exams, dateLabel, busy, onAccount, onRefresh, onViewAll }: ExamPanelProps): React.JSX.Element {
  const credentials = state.phase === 'credentials-required'
  const loading = busy || state.phase === 'authenticating' || state.phase === 'loading'
  const issue = state.issues.exams || (state.phase === 'error' ? state.message : null)
  return <section className="today-section today-exams" aria-labelledby="exams-heading">
    <div className="section-heading">
      <div>
        <h2 id="exams-heading">{t('今日考试')}</h2>
        {exams.examWeek && <strong className="exam-week">{t('考试周')}</strong>}
        <span>{dateLabel} {t('· 北京时间')}</span>
      </div>
      <button className="primary" disabled={loading} onClick={credentials ? onAccount : onRefresh}>
        {credentials ? t('设置学校账号') : loading ? t('正在读取…') : t('刷新考试安排')}
      </button>
    </div>
    {issue && <div className="notice" role="status">{msg(issue)}</div>}
    {exams.cached && <div className="notice" role="status">{t('当前显示上次读取的考试安排，请刷新核对。')}</div>}
    {exams.incomplete && <div className="notice" role="status">{t('部分考试日期无法识别，请查看完整考试表。')}</div>}
    <div className="schedule card">
      {exams.rows.length ? exams.rows.map(exam => <article className="today-exam" key={exam.id}>
        <div className="exam-time">
          <span>{t('开考')}</span><strong>{exam.startTime || t('待公布')}</strong>
          <small>{t('入场：')}{exam.admissionTime || t('未提供')}</small>
        </div>
        <div className="exam-title">
          <span>{exam.code}</span>
          <h3>{exam.title || t('课程名称未提供')}</h3>
          <small>{t('考试时长')}{t('：')}{exam.duration || t('未提供')}</small>
        </div>
        <div className="exam-venue">
          <span>{t('考场')}</span><strong>{exam.room || t('待公布')}</strong>
          <small>{t('座位：')}{exam.seat || t('待公布')}
            {exam.area && <> · {t('区域：')}{exam.area}</>}
            {exam.entrance && <> · {t('入口：')}{exam.entrance}</>}
          </small>
        </div>
      </article>) : <div className="empty today-empty">
        {exams.confirmedEmpty ? <><h3>{t('今天没有考试安排')}</h3><p>{t('eBridge 个人考试表中没有今天的场次。')}</p></> :
          <><h3>{loading ? t('等待考试安排') : t('暂时无法确认今天的考试')}</h3>
          {!issue && !state.examsAt && <p>{t('连接后从学校 Timetables 总览读取个人考试表。')}</p>}</>}
      </div>}
      <div className="schedule-footer">
        <span>eBridge · {t('读取时间：')}{updatedAt(state.examsAt)}</span>
        <button className="text-button" onClick={onViewAll}>{t('查看全部考试')} →</button>
      </div>
    </div>
  </section>
}
