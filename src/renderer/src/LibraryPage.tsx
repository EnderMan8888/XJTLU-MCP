import { english, count, msg, t, bookingStatus } from '../../shared/i18n'
import {useEffect,useState} from 'react'
import { SchoolLoginActions } from './SchoolLoginActions'
import { libraryBookingSuspensionMessage, libraryReservationActionLabels, type BookingDraft, type LibraryBridge, type LibraryBookingResult, type LibraryReservation, type LibraryReservationAction, type LibraryState, type SeatSearch } from '../../shared/library'
import {phases,updatedAt} from './presentation'
import {libraryManualWindow,libraryNowWindow} from '../../shared/library-time'
import {useCampusClock} from './useCampusClock'
import {beijingDate} from '../../shared/academic-calendar'

const campusName=(name:string):string=>name==='SIP Campus'?t('园区'):t('太仓')
function errorMessage(error:unknown):string{return error instanceof Error?error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''):'操作未完成，请重试。'}

export function LibraryPage({state,api,autoRelogin,onAccount}:{state:LibraryState;api:LibraryBridge;autoRelogin:boolean;onAccount:()=>void}):React.JSX.Element{
  const [view,setView]=useState<'booking'|'records'>('booking')
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const now=useCampusClock(),today=beijingDate(now)
  const [floorId,setFloorId]=useState(0),[times,setTimes]=useState(()=>libraryManualWindow())
  const [automatic,setAutomatic]=useState(true)
  const [seatId,setSeatId]=useState(0),[seatFilter,setSeatFilter]=useState(''),[onlyFree,setOnlyFree]=useState(false)
  const [title,setTitle]=useState(''),[memo,setMemo]=useState('')
  const [draft,setDraft]=useState<BookingDraft|null>(null),[accepted,setAccepted]=useState(false),[captcha,setCaptcha]=useState(''),[captchaImage,setCaptchaImage]=useState('')
  const [agentRequestId,setAgentRequestId]=useState<string|null>(null)
  const [result,setResult]=useState<LibraryBookingResult|null>(null),[records,setRecords]=useState<LibraryReservation[]|null>(null)
  const [reservationAction,setReservationAction]=useState<{record:LibraryReservation; action:LibraryReservationAction}|null>(null)
  useEffect(()=>{
    if(state.floors.some(f=>f.id===floorId))return
    setFloorId(state.floors.find(f=>f.campus==='SIP Campus')?.id??state.floors[0]?.id??0)
    setSeatId(0)
  },[floorId,state.floors])
  useEffect(()=>{setRecords(null);setReservationAction(null);setSeatId(0)},[today])
  useEffect(()=>{if(state.booking.phase!=='connected'){setRecords(null);setDraft(null);setReservationAction(null)}},[state.booking.phase])
  useEffect(()=>{if(agentRequestId&&state.agentBooking?.id!==agentRequestId){setDraft(null);setAgentRequestId(null)}},[agentRequestId,state.agentBooking?.id])
  const run=async(operation:()=>Promise<void>):Promise<void>=>{setBusy(true);setError('');try{await operation()}catch(e){setError(errorMessage(e))}finally{setBusy(false)}}
  useEffect(()=>{if(!api)return;let live=true;void api.refresh().catch(()=>{if(live)setError('楼层列表读取失败，请点击“更新楼层”。')});return()=>{live=false}},[api])
  const query:SeatSearch={floorId,...times,...(automatic?{startMode:'now' as const}:{})}
  const closed=automatic&&!libraryNowWindow(now)
  const invalidTime=automatic?closed:!times.date||!times.start||!times.end||times.start>=times.end||times.date<today
  const matching=!invalidTime&&(!automatic||times.date===today)&&state.search&&state.search.startMode===query.startMode&&state.search.floorId===floorId&&state.search.date===times.date&&state.search.start===times.start&&state.search.end===times.end
  const floorSeats=state.seats.filter(s=>s.floorId===floorId)
  const seats=matching?floorSeats.filter(s=>(!onlyFree||s.available)&&s.name.toLowerCase().includes(seatFilter.toLowerCase())):[]
  const seat=matching?floorSeats.find(s=>s.id===seatId):undefined
  const ready=state.booking.phase==='connected'
  const suspension=state.bookingSuspension&&state.bookingSuspension.endDate>=today?state.bookingSuspension:null
  const canBook=ready&&!suspension
  const canRead=ready || autoRelogin && state.booking.phase==='expired'
  const needsCredentials=state.booking.phase==='credentials-required'
  const connectAccount=():void=>{
    if(needsCredentials){onAccount();return}
    void run(api.connect)
  }
  const connectLabel=needsCredentials?t('设置学校账号'):ready?t('重新连接'):t('连接学校账号')
  const loadRecords=():void=>{setView('records');void run(async()=>setRecords(await api.getReservations()))}
  const confirmReservationAction=():void=>{
    if(!reservationAction||!ready)return
    const {record,action}=reservationAction
    setReservationAction(null)
    void run(async()=>{
      const reply=await api.operateReservation(record.id,action)
      setResult(reply)
      if(reply.ok||reply.uncertain){
        setRecords(null)
        setRecords(await api.getReservations())
      }
    })
  }
  const querySeats=():void=>{void run(async()=>{
    const window=automatic?libraryNowWindow():times
    if(!window)throw new Error('今天已无可预约到 22:00 的时段，请修改日期或时间。')
    setSeatId(0);setResult(null);setTimes(window)
    await api.searchSeats({floorId,...window,...(automatic?{startMode:'now' as const}:{})})
    const latest=await api.getState()
    if(latest.search?.floorId===floorId)setTimes({date:latest.search.date,start:latest.search.start,end:latest.search.end})
  })}
  const review=(requestId?:string):void=>{void run(async()=>{
    const value=requestId?await api.reviewAgentBooking(requestId):await api.prepareBooking({...query,seatId,title,memo})
    setAgentRequestId(requestId??null);setDraft(value);setAccepted(false);setCaptcha('');setCaptchaImage('')
    if(value.captchaMode==='1')setCaptchaImage(await api.getCaptcha())
  })}
  const dismissDraft=():void=>{if(agentRequestId)void run(()=>api.cancelAgentBooking(agentRequestId));setDraft(null);setAgentRequestId(null)}
  const submitDraft=(value:BookingDraft):void=>{void run(async()=>{
    const reply=agentRequestId?await api.submitAgentBooking(agentRequestId,value.id,accepted,captcha):await api.submitBooking(value.id,accepted,captcha)
    setResult(reply);setDraft(null);setAgentRequestId(null);setSeatId(0)
  })}
  const chooseFloor=(id:number):void=>{setFloorId(id);setSeatId(0);setView('booking');setError('')}
  const changeTime=(field:'date'|'start'|'end',value:string):void=>{setTimes(t=>({...t,[field]:value}));setSeatId(0)}
  return <>
    <div className="heading"><div><div className="eyebrow">LIBRARY · SEATS & RESERVATIONS</div><h1>{t('找个座位，安排学习。')}</h1><p>{t('选择楼层、具体座位、日期和时段，确认后提交预约。')}</p></div><div className="ams-icon">▥</div></div>
    <section className="card connection">
      <div className="connection-top">
        <div>
          <span className={`status status-${state.booking.phase}`}><span />{msg(phases[state.booking.phase])}</span>
          <h2>{t('图书馆学校账号')}</h2>
          <p>{msg(state.booking.message)}</p>
        </div>
        <div className="actions">
          <SchoolLoginActions phase={state.booking.phase} disabled={!api||busy} onManual={()=>void run(api.showLogin)} onRetry={()=>void run(api.connect)}>
            <button disabled={!api||busy||state.booking.phase==='authenticating'} onClick={connectAccount}>{connectLabel}</button>
            <button className="primary" disabled={!api||busy} onClick={()=>setView('booking')}>{t('选座预约 ↗')}</button>
          </SchoolLoginActions>
        </div>
      </div>
    </section>
    {suspension&&<div className="attention-banner" role="status">
      <div><strong>{t('座位预约已暂停')}</strong><p>{t('学校显示的日期为')} {suspension.startDate} {t('至')} {suspension.endDate}{t('。仍可查询座位和预约记录。')}</p></div>
      <button className="text-button" disabled={busy} onClick={()=>void run(()=>api.refresh())}>{t('刷新状态')}</button>
    </div>}
    <div className="view-tabs" role="group" aria-label={t('图书馆功能')}><button className={view==='booking'?'active':''} onClick={()=>setView('booking')}>{t('选座预约')}</button><button className={view==='records'?'active':''} disabled={!canRead||busy} onClick={loadRecords}>{t('我的预约')}</button></div>
    {state.agentBooking?.phase==='pending'&&<div className="attention-banner" role="status"><div><strong>{t('Agent 请求预约')} {state.agentBooking.seat}</strong><p>{state.agentBooking.selection.date} · {state.agentBooking.selection.startMode==='now'?t('现在起'):state.agentBooking.selection.start}–{state.agentBooking.selection.end}</p></div><div className="actions"><button disabled={busy} onClick={()=>void run(()=>api.cancelAgentBooking(state.agentBooking!.id))}>{t('拒绝')}</button><button className="primary" disabled={busy||!canBook} onClick={()=>review(state.agentBooking!.id)}>{t('核对预约')}</button></div></div>}
    {error&&<div className="notice error" role="alert">{msg(error)}</div>}
    {result&&<div className={`notice ${result.ok?'success':result.uncertain?'':'error'}`} role="status"><strong>{msg(result.message)}</strong><div><button className="text-button" disabled={!canRead||busy} onClick={loadRecords}>{t('查看我的预约')}</button></div></div>}
    {view==='booking'&&<>
      <div className="section-heading"><div><h2>{t('选座预约')}</h2><span>{msg(state.message)}</span></div><button className="text-button" disabled={busy||state.phase==='loading'} onClick={()=>void run(()=>api.refresh())}>{state.phase==='loading'?t('正在读取楼层…'):t('更新楼层')}</button></div>
      <section className="card"><div className="module-filters library-search">
        <label>{t('校区 / 楼层')}<select value={floorId||''} disabled={busy} onChange={e=>chooseFloor(Number(e.target.value))}><option value="" disabled>{t('请选择楼层')}</option>{state.floors.map(f=><option key={f.key} value={f.id}>{campusName(f.campus)} · {f.name}{t('（空位')} {f.free}/{f.total}{t('）')}</option>)}</select></label>
        {closed?<div className="library-now-window" role="status"><strong>{t('今天的即时预约已结束')}</strong><small>{t('请选择其他日期和时段。')}</small></div>:automatic?<div className="library-now-window"><strong>{t('今天 · 现在起 — 22:00')}</strong><small>{t('查询和提交时自动更新开始时间')}</small></div>:<>
          <label>{t('日期')}<input type="date" min={today} value={times.date} disabled={busy} onChange={e=>changeTime('date',e.target.value)}/></label>
          <label>{t('开始')}<input type="time" step="60" value={times.start} disabled={busy} onChange={e=>changeTime('start',e.target.value)}/></label>
          <label>{t('结束')}<input type="time" step="60" value={times.end} disabled={busy} onChange={e=>changeTime('end',e.target.value)}/></label>
        </>}
        <button className="text-button" disabled={busy} onClick={()=>{setAutomatic(!automatic);setSeatId(0);setTimes(libraryManualWindow());setError('')}}>{automatic?t('修改日期 / 时段'):t('恢复现在至 22:00')}</button>
        <button className="primary" disabled={busy||!canRead||!floorId||invalidTime} onClick={querySeats}>{busy?t('正在查询…'):suspension?t('查询座位'):t('查询可预约座位')}</button>
      </div></section>
      {!state.floors.length&&<div className="notice">{t('点击“更新楼层”读取学校可预约的楼层列表。')}</div>}
      {!automatic&&invalidTime&&<div className="notice">{t('请选择有效的日期和起止时间。')}</div>}
      {!ready&&<div className="notice">{t('请先连接学校账号，再查询具体座位。')}</div>}
      {state.seatIssue&&state.seatIssue!==error&&<div className="notice">{msg(state.seatIssue)}</div>}
      <div className="section-heading"><div><h2>{t('选择具体座位')}</h2><span>{matching?(english() ? `${floorSeats.filter(s=>s.available).length} of ${count(floorSeats.length, 'seat')} ${suspension ? 'fit this time' : 'available'}` : `${floorSeats.filter(s=>s.available).length} 个${suspension?'符合所选时段':'在所选时段可预约'} · ${floorSeats.length} 个座位`):t('选择日期和时段后查询')}</span></div></div>
      <section className="card library-seats"><div className="module-filters"><label className="seat-checkbox"><input type="checkbox" checked={onlyFree} onChange={e=>setOnlyFree(e.target.checked)}/>{suspension?t('仅显示符合时段的座位'):t('仅显示可预约')}</label><label className="course-search">{t('座位号')}<input value={seatFilter} onChange={e=>setSeatFilter(e.target.value)} placeholder={t('查找座位号')}/></label></div>{!matching?<div className="empty"><h3>{t('等待所选时段的座位数据')}</h3><p>{t('修改楼层或时间后，需重新查询。')}</p></div>:!seats.length?<div className="empty"><h3>{t('没有匹配的座位')}</h3><p>{t('可更换楼层、日期或时段。')}</p></div>:<div className="seat-grid">{seats.map(s=><button key={s.id} type="button" className={`seat-choice ${s.available?'available':'unavailable'} ${seatId===s.id?'selected':''}`} aria-pressed={seatId===s.id} disabled={busy} onClick={()=>setSeatId(s.id)}><strong>{s.name}</strong><span>{s.onlyView?t('仅现场预约'):s.available?(suspension?t('符合所选时段'):t('可预约')):t('该时段不可预约')}</span></button>)}</div>}<div className="schedule-footer"><span>{t('可预约状态以提交时学校校验为准')}</span>{matching&&<span>{t('上次更新时间：')}{updatedAt(state.seatsAt)}</span>}</div></section>
      {seat&&<section className="card booking-selection"><h2>{t('已选')} {seat.name}</h2><p>{times.date} · {times.start}–{times.end}</p><div className="booking-time-info"><span>{t('开放：')}{seat.open.map(t=>`${t.start}–${t.end}`).join(t('；'))||t('未提供')}</span><span>{t('已有占用：')}{seat.occupied.map(t=>`${t.start}–${t.end}`).join(t('；'))||t('无')}{seat.minMinutes?(english() ? ` · Min ${seat.minMinutes} min` : ` · 最短 ${seat.minMinutes} 分钟`):''}{seat.maxMinutes?(english() ? ` · Max ${seat.maxMinutes} min` : ` · 最长 ${seat.maxMinutes} 分钟`):''}</span></div><div className="module-filters"><label>{t('预约主题')}<input value={title} maxLength={100} onChange={e=>setTitle(e.target.value)} disabled={busy}/></label><label className="booking-memo">{t('备注')}<input value={memo} maxLength={500} onChange={e=>setMemo(e.target.value)} disabled={busy}/></label><button className="primary" disabled={busy||!canBook||!seat.available} onClick={()=>review()}>{busy?t('正在核对…'):t('核对并预约')}</button></div></section>}
    </>}
    {view==='records'&&<>
      <div className="section-heading"><div><h2>{t('我的预约')}</h2><span>{t('今日记录 · 学校当前返回的预约状态')}</span></div><button className="text-button" disabled={busy||!canRead} onClick={loadRecords}>{t('刷新记录')}</button></div>
      <section className="card schedule">{records===null?<div className="empty"><h3>{t('等待读取预约记录')}</h3></div>:!records.length?<div className="empty"><h3>{t('学校当前未返回今日预约')}</h3></div>:<div className="table-scroll">
        <table><thead><tr><th>{t('座位')}</th><th>{t('开始')}</th><th>{t('结束')}</th><th>{t('学校状态')}</th><th>{t('操作')}</th></tr></thead>
          <tbody>{records.map(record=><tr key={record.id}>
            <td>{record.seat||t('请打开学校原页核对')}</td><td>{record.begin}</td><td>{record.end}</td>
            <td>{bookingStatus(record.status)||'—'}{record.returnBy&&<small>{english() ? `Return by ${record.returnBy}` : `请在 ${record.returnBy} 前返回`}</small>}</td>
            <td>{record.availableActions?.length ? <div className="actions library-record-actions">{record.availableActions.map(action=>
              <button type="button" key={action} disabled={busy||!ready} onClick={()=>setReservationAction({record,action})}>{msg(libraryReservationActionLabels[action])}</button>
            )}</div> : '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>}</section>
    </>}
    {reservationAction&&<div className="modal-backdrop"><section className="modal booking-modal" role="dialog" aria-modal="true" aria-labelledby="library-reservation-action" onKeyDown={event=>{if(event.key==='Escape')setReservationAction(null)}}>
      <h2 id="library-reservation-action">{reservationAction.action === 'check_out' ? t('确认签退') : t('确认暂离')}</h2>
      <p>{reservationAction.record.seat||t('所选座位')} · {reservationAction.record.begin} {t('至')} {reservationAction.record.end}</p>
      <p>{reservationAction.action==='check_out'?t('签退会结束这条座位预约。'):t('暂离成功后，请按学校显示的时间返回。')}</p>
      <div className="actions"><button type="button" autoFocus onClick={()=>setReservationAction(null)}>{t('取消')}</button><button type="button" className="primary" disabled={busy||!ready} onClick={confirmReservationAction}>{english() ? msg(libraryReservationActionLabels[reservationAction.action]) : reservationAction.action === 'check_out' ? '确认签退' : '确认暂离'}</button></div>
    </section></div>}
    <footer className="page-footer"><p>{t('学校账号由首页统一管理，预约请求只在你确认后提交。')}</p><button className="text-button" disabled={busy} onClick={()=>void run(()=>api.openSource())}>{t('打开学校预约原页 ↗')}</button></footer>
    {draft&&<div className="modal-backdrop"><section className="modal booking-modal" role="dialog" aria-modal="true" aria-labelledby="booking-review"><h2 id="booking-review">{t('确认本次座位预约')}</h2><div className="booking-review"><strong>{msg(draft.floor)} · {draft.seat}</strong><p>{draft.date} · {draft.startMode==='now'?(english() ? `Now (about ${draft.start})` : `现在起（约 ${draft.start}）`):draft.start}–{draft.end}</p>{draft.title&&<p>{t('主题：')}{draft.title}</p>}{draft.memo&&<p>{t('备注：')}{draft.memo}</p>}</div>{draft.requiresNotice&&<><h3>{t('学校预约须知')}</h3><div className="booking-notice">{draft.notice}</div><label className="seat-checkbox"><input type="checkbox" checked={accepted} disabled={busy} onChange={e=>setAccepted(e.target.checked)}/>{t('我已阅读并同意本次预约须知')}</label></>}{draft.captchaMode==='1'&&<div className="booking-captcha">{captchaImage&&<img src={captchaImage} alt={t('学校预约验证码')}/>}<button disabled={busy} onClick={()=>void run(async()=>setCaptchaImage(await api.getCaptcha()))}>{t('更换验证码')}</button><label>{t('验证码')}<input value={captcha} onChange={e=>setCaptcha(e.target.value)} autoComplete="off"/></label></div>}{draft.captchaMode==='2'&&<p>{t('学校要求滑块验证，确认后会打开官方窗口供你继续。')}</p>}{draft.startMode==='now'&&<p>{t('即时预约的开始时间会在提交时按当前时间更新，结束时间为 22:00。')}</p>}<p className="muted">{t('确认有效期两分钟。提交时会再次校验座位状态。')}</p>{suspension&&<p role="alert">{msg(libraryBookingSuspensionMessage(suspension))}</p>}<div className="actions"><button disabled={busy} onClick={dismissDraft}>{agentRequestId?t('取消请求'):t('返回修改')}</button><button className="primary" disabled={busy||!canBook||(draft.requiresNotice&&!accepted)||(draft.captchaMode==='1'&&!captcha.trim())} onClick={()=>submitDraft(draft)}>{busy?t('正在提交，请等待…'):draft.captchaMode==='2'?t('继续学校验证'):t('确认提交预约')}</button></div></section></div>}
  </>
}
