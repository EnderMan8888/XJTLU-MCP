import { academicLabel } from '../../shared/i18n/academic'
import { english, count, msg, t } from '../../shared/i18n'
import {useEffect,useState} from 'react'
import { useCampusClock } from './useCampusClock'
import type {AmsBridge,AmsState} from '../../shared/ams'
import type {EbridgeState} from '../../shared/ebridge'
import {ebridgeTimetableForDate} from '../../shared/ebridge-timetable'
import {amsRelativeDays,attendanceForDay,matchModuleAttendance,moduleAttendanceLabels} from '../../shared/module-attendance'
import {updatedAt} from './presentation'

export function AmsSchedule({state,ebridge,api,busy,run}:{state:AmsState;ebridge:EbridgeState;api:AmsBridge;busy:boolean;run:(operation:()=>Promise<void>)=>Promise<void>}):React.JSX.Element {
  const [selected,setSelected]=useState(0)
  const now=useCampusClock()
  const [error,setError]=useState('')
  const days=amsRelativeDays(now),active=days.find(day=>day.offset===selected)??days[0],date=active.date
  const timetable=ebridgeTimetableForDate(ebridge,date)
  const entries=timetable.rows.map(session=>({id:session.id,moduleCode:session.code,moduleTitle:session.title,date,time:session.time,room:session.room,teachingGroup:[session.type,session.group].filter(Boolean).join(' ')}))
  const source=attendanceForDay(state,timetable,ebridge.timetableTerm)
  const known=timetable.known
  const matched=matchModuleAttendance(entries,source?.records??[])

  useEffect(()=>{
    setError('')
    if(!api||!date||!known||!ebridge.timetableTerm||!entries.length||state.phase!=='connected')return
    let live=true
    void api.loadScheduleAttendance(date).catch(()=>{if(live)setError('单节考勤读取未完成，请刷新 AMS 数据后重试。')})
    return()=>{live=false}
  },[api,date,state.fetchedAt,state.phase,known,entries.length,timetable.week,timetable.message,ebridge.timetableAt,ebridge.timetableTerm?.year,ebridge.timetableTerm?.semester])

  return <>
    {ebridge.issues.timetable&&<div className="notice" role="status">{msg(ebridge.issues.timetable)}{ebridge.timetableAt&&t(' 以下保留上次读取的 Timetable。')}</div>}
    {timetable.message&&<div className="notice" role="status">{msg(timetable.message)}</div>}
    {source?.issue&&<div className="notice" role="status">{msg(source.issue)}{source.fetchedAt&&t(' 读取失败的课程保留上次核对结果。')}</div>}
    {error&&<div className="notice" role="alert">{msg(error)}</div>}
    <div className="section-heading"><div><h2>{msg(active.label)}{t('的课程')}</h2><span>{date} {t('· 课程与教室：eBridge Timetable · 签到：AMS Module')}</span></div><button className="text-button" disabled={!api||busy} onClick={()=>void run(()=>api.openModuleSource())}>{t('打开 Module 原页 ↗')}</button></div>
    <section className="schedule card">
      <div className="schedule-toolbar"><div className="day-tabs" role="group" aria-label={t('课表日期')}>{days.map(day=><button key={day.offset} className={selected===day.offset?'day active':'day'} aria-pressed={selected===day.offset} onClick={()=>setSelected(day.offset)}>{msg(day.label)}<span>{day.date.slice(5)}</span></button>)}</div><span className="count">{known? (english() ? count(entries.length, 'class', 'classes') : `共 ${entries.length} 节`):t('等待读取')}</span></div>
      {!known?<div className="empty"><div className="empty-icon">▤</div><h3>{ebridge.phase==='error'?(english() ? `Couldn’t load ${msg(active.label).toLowerCase()}’s timetable` : `${msg(active.label)}的课表读取未完成`):(english() ? `Waiting for ${msg(active.label).toLowerCase()}’s timetable` : `等待读取${msg(active.label)}的 Timetable`)}</h3><p>{t('刷新课程后，从 eBridge Timetable 提取课程、时间和教室。')}</p></div>
        :!entries.length?<div className="empty"><div className="empty-icon">✓</div><h3>{timetable.message?.includes('无法识别')?(english() ? `Check ${msg(active.label).toLowerCase()}’s timetable` : `${msg(active.label)}的课表需要核对`):(english() ? `No classes ${msg(active.label).toLowerCase()}` : `${msg(active.label)}没有课程安排`)}</h3></div>
        :<div className="table-scroll"><table><thead><tr><th>{t('时间 / 日期')}</th><th>{t('课程 · Timetable')}</th><th>{t('教室 / 教学组')}</th><th>{t('签到状态 · Module')}</th></tr></thead><tbody>{entries.map((entry,index)=>{
          const record=matched[index]
          const status=record?.attendance??(source?.fetchedAt?'unmatched':'unavailable')
          const label=status==='unavailable'&&source?.loading?t('正在核对…'):status==='unavailable'&&source?.issue?t('暂不可用'):msg(moduleAttendanceLabels[status])
          return <tr key={entry.id}>
            <td><strong>{entry.time||t('时间未提供')}</strong><small>{entry.date}</small></td><td><strong>{entry.moduleTitle}</strong><small>{entry.moduleCode||t('课程代码未提供')}</small></td>
            <td><strong>{entry.room||t('Timetable 未提供教室')}</strong><small>{[academicLabel(timetable.rows[index].type),timetable.rows[index].group].filter(Boolean).join(' ')||'—'}</small></td>
            <td><span className={`attendance attendance-${status}`} title={msg(record?.statusName)||undefined}>{msg(label)}</span>{record?.attendance==='present'&&record.signTime&&<small>{t('签到：')}{record.signTime}</small>}</td>
          </tr>
        })}</tbody></table></div>}
      <div className="schedule-footer"><span>eBridge Timetable{ebridge.localCache.restored.includes('timetable') ? t('（本地缓存）') : ''}{t('：')}{updatedAt(ebridge.timetableAt)}</span><span>{t('Module 单节考勤核对：')}{updatedAt(source?.fetchedAt??null)}</span></div>
    </section>
  </>
}
