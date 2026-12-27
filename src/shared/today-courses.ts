import type { AmsState } from './ams'
import type { ModuleAttendanceSnapshot, ModuleAttendanceStatus } from './modules'
import type { EbridgeSession, EbridgeState } from './ebridge'
import { beijingDate } from './academic-calendar.ts'
import { ebridgeTimetableForDate } from './ebridge-timetable.ts'
import {attendanceForDay,matchModuleAttendance} from './module-attendance.ts'

export interface TodayCourse extends EbridgeSession {attendance:ModuleAttendanceStatus|'unmatched'|'unavailable';signTime:string;statusName:string}

export function todayCourses(ebridge:EbridgeState,ams:AmsState,now=Date.now()):{date:string;week:number|null;known:boolean;message:string|null;snapshot:ModuleAttendanceSnapshot|null;rows:TodayCourse[]} {
  const day=ebridgeTimetableForDate(ebridge,beijingDate(now))
  const {date,rows:sessions}=day
  const snapshot=attendanceForDay(ams,day,ebridge.timetableTerm)
  // Only Module > the matching course > individual class records are valid.
  // The homepage timetable's status is intentionally never consulted here.
  const records=snapshot?.records??[]
  const matched=matchModuleAttendance(sessions.map(s=>({moduleCode:s.code,date,time:s.time,teachingGroup:`${s.type} ${s.group}`})),records)
  return {...day,snapshot,rows:sessions.map((s,index)=>{
    const record=matched[index]
    return {...s,attendance:record?.attendance??(snapshot?.fetchedAt?'unmatched':'unavailable'),signTime:record?.attendance==='present'?record.signTime:'',statusName:record?.statusName??''}
  })}
}
