import { interfaceText } from './interfaceText.ts'
import { serviceText } from './serviceText.ts'

export const languages = ['zh-CN', 'en'] as const
export type Language = typeof languages[number]
let current: Language = 'zh-CN'

export function setLanguage(value: Language): void { current = value }
export function language(): Language { return current }
export function english(): boolean { return current === 'en' }
export function locale(): string { return english() ? 'en-GB' : 'zh-CN' }
export function count(n: number, noun: string, plural = noun + 's'): string {
  return n + ' ' + (n === 1 ? noun : plural)
}

const catalogue = { ...interfaceText, ...serviceText }
export function t(key: keyof typeof catalogue): string {
  return english() ? catalogue[key] : key
}

// Only replace the marker inserted by our link scrubber. Keep university
// content and user-entered text in their original language.
export function redactedText(text: string): string {
  return english() ? text.replaceAll('[学校链接]', '[university link]') : text
}

// Keep service snapshots in their original form. Localise only display fields
// when rendering or projecting them into MCP, including already cached errors.
// Never feed mail bodies, module titles, filenames or user input through this.
function sentence(text: string): string {
  if (Object.hasOwn(catalogue, text)) return catalogue[text as keyof typeof catalogue]
  let m: RegExpMatchArray | null
  if ((m = text.match(/^学校已暂停座位预约。学校显示的日期为 ([^。]+) 至 ([^。]+)。$/))) return 'The library has suspended seat bookings from ' + m[1] + ' to ' + m[2] + '.'
  if ((m = text.match(/^(AMS|eBridge) 刷新未完成，保留先前可用结果。$/))) return 'Couldn’t refresh ' + m[1] + '. Showing the last available data.'
  if ((m = text.match(/^(\d+) 门课的分项成绩尚无法确认学期，可在所有成绩中查看。$/))) return 'The semester is unknown for ' + count(+m[1], 'module') + '. Request all results to see the assessment marks.'
  if ((m = text.match(/^单节考勤目前仅支持北京时间今天、昨天、明天：([^。]+)。$/))) return 'Attendance is available only for yesterday, today and tomorrow in Beijing (' + m[1].replaceAll('、', ', ') + ').'
  if ((m = text.match(/^请指定北京时间 ([^。]+) 至 ([^。]+) 内的有效日期范围。$/))) return 'Choose a valid date range between ' + m[1] + ' and ' + m[2] + ' (Beijing time).'
  if ((m = text.match(/^AMS Module 中未找到课程：([^。]+)。$/))) return 'Missing from AMS Modules: ' + m[1].replaceAll('、', ', ') + '.'
  if ((m = text.match(/^以下课程的单节考勤未更新：([^。]+)。$/))) return 'Couldn’t refresh sign-ins for ' + m[1].replaceAll('、', ', ') + '.'
  if ((m = text.match(/^Outlook 返回了邮箱错误页（HTTP (\d+)）。$/))) return 'Outlook returned an error (HTTP ' + m[1] + ').'
  if ((m = text.match(/^邮箱([^。]+)（(-?\d+)）。$/))) return 'XJTLU Mail · ' + sentence(m[1]) + ' (' + m[2] + ').'
  if ((m = text.match(/^邮箱入口当前无法访问（HTTP (\d+)）。$/))) return 'XJTLU Mail is unavailable (HTTP ' + m[1] + ').'
  if ((m = text.match(/^邮箱服务器返回 HTTP (\d+)。$/))) return 'The mail server returned HTTP ' + m[1] + '.'
  if ((m = text.match(/^Exchange 拒绝了该邮件操作(?:（([^。]+)）)?。$/))) return 'Exchange rejected this mail request' + (m[1] ? ' (' + m[1] + ')' : '') + '.'
  if ((m = text.match(/^可更新至 ([^。]+)，点击重新安装即可更新。$/))) return 'Reinstall to update to ' + m[1] + '.'
  if ((m = text.match(/^可更新至 ([^。]+)，请从托盘退出 Harness 后再安装。$/))) return 'Quit Harness from the system tray, then install ' + m[1] + '.'
  if ((m = text.match(/^无法解析 MiMo Code 的 ([^。]+)。$/))) return 'Couldn’t parse ' + m[1] + ' for MiMo Code.'
  if ((m = text.match(/^已开启，可向本机 Agent 提供 (\d+) 项校园工具。$/))) return count(+m[1], 'campus tool') + ' available to agents on this PC.'
  if ((m = text.match(/^图书馆跳转被拦截（([^。]+)）。$/))) return 'Blocked a library redirect to ' + m[1] + '.'
  if ((m = text.match(/^图书馆页面加载失败（错误码 ([^。]+)）。$/))) return 'Couldn’t load the library page (error ' + m[1] + ').'
  if ((m = text.match(/^图书馆页面意外关闭（([^。]+)）。$/))) return 'The library page closed unexpectedly (' + m[1] + ').'
  if ((m = text.match(/^该座位(至少预约|每次最多预约) (\d+) 分钟。$/))) return (m[1] === '至少预约' ? 'Minimum' : 'Maximum') + ' booking length for this seat is ' + count(+m[2], 'minute') + '.'
  if ((m = text.match(/^预约备注最多 (\d+) 个字符。$/))) return 'Limit your booking notes to ' + count(+m[1], 'character') + '.'
  if ((m = text.match(/^学校已确认预约成功：([^。]+)，([^。]+)。$/))) return 'Booking confirmed for ' + m[1] + ' on ' + m[2] + '.'
  if ((m = text.match(/^学校当前不允许这条预约(暂离|签退)，请刷新预约记录。$/))) return 'You can’t ' + sentence(m[1]).toLowerCase() + ' right now. Refresh My bookings.'
  if ((m = text.match(/^学校已确认(暂离|签退)成功。$/))) return m[1] === '暂离' ? 'Your break has started.' : 'You’ve checked out.'
  if ((m = text.match(/^(暂离|签退)未能完成，请核对我的预约。$/))) return 'Couldn’t ' + sentence(m[1]).toLowerCase() + '. Check My bookings.'
  if ((m = text.match(/^([^。]+)查询未成功（HTTP (\d+)），请稍后再查或打开学校原页。$/))) return 'Couldn’t load ' + sentence(m[1]).toLowerCase() + ' (HTTP ' + m[2] + '). Try again later or open the library website.'
  if ((m = text.match(/^学校状态 (\d+)$/))) return 'Library status ' + m[1]
  if ((m = text.match(/^(园区|太仓) ([^。]+)$/))) return sentence(m[1]) + ' · ' + m[2]
  if ((m = text.match(/^(安装|卸载)完成。请重新打开 ([^。]+)。$/))) return (m[1] === '安装' ? 'Installed.' : 'Uninstalled.') + ' Restart ' + (m[2] === '腾讯 WorkBuddy' ? 'Tencent WorkBuddy' : m[2]) + '.'
  if ((m = text.match(/^(安装|卸载|打开插件页)未完成，请检查配置后重试。$/))) return 'Couldn’t ' + (m[1] === '打开插件页' ? 'open the plugin page' : sentence(m[1]).toLowerCase()) + '. Check your settings and try again.'
  return text
}

export function msg(text: string): string
export function msg(text: string | null): string | null
export function msg(text: string | null | undefined): string | null | undefined
export function msg(text: string | null | undefined): string | null | undefined {
  if (!english() || !text || !/[\p{Script=Han}。：；（）]/u.test(text)) return text
  const direct = sentence(text)
  if (direct !== text) return direct
  // A service can append a login hint or combine issues from multiple sources.
  return text.split(/(?<=。)\s*/u).filter(Boolean).map(sentence).join(' ').replaceAll('[学校链接]', '[university link]')
}

export function bookingStatus(value: string): string {
  if (!english()) return value
  return value.split('、').map(label => label === '暂离' ? 'On a break' : label === '已签到' ? 'Checked in' : msg(label)).join(', ')
}
