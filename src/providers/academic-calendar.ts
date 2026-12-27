import type { AcademicCalendar } from '../shared/academic-calendar.ts'

export const calendarIndex = 'https://www.xjtlu.edu.cn/wp-json/wp/v2/media?search=calendar&per_page=50&_fields=source_url'
const day = 86_400_000
const iso = (stamp: number): string => new Date(stamp).toISOString().slice(0, 10)
const academicYear = (start: number): string => start + '/' + String(start + 1).slice(-2)

// Only public student editions on the university website. Never follow a URL
// into eBridge or a third-party mirror, even if it appears in the media feed.
export function calendarEditions(input: unknown): Map<string, string> {
  const editions = new Map<string, string>()
  if (!Array.isArray(input)) return editions
  for (const item of input) {
    if (typeof item?.source_url !== 'string') continue
    let url: URL
    try { url = new URL(item.source_url) } catch { continue }
    if (url.origin !== 'https://www.xjtlu.edu.cn' || url.search || url.hash || url.username || url.password) continue
    const path = url.pathname.match(/^\/wp-content\/uploads\/\d{4}\/\d{2}\/([a-z0-9_.()%~-]+\.pdf)$/i)
    if (!path) continue
    const name = path[1].replaceAll('%20', '-')
    if (!/academic[-_.]*calendar/i.test(name) || !/student/i.test(name) || /staff/i.test(name)) continue
    const year = name.match(/(20\d{2})[-_.]*(?:20)?(\d{2})(?!\d)/)
    if (!year || String(Number(year[1]) + 1).slice(-2) !== year[2]) continue
    const key = academicYear(Number(year[1]))
    // The public media feed is newest first. Ignore superseded editions.
    if (!editions.has(key)) editions.set(key, url.href)
  }
  return editions
}

export interface CalendarCell { text: string; x: number; y: number; width: number; height: number }
interface Fill { left: number; right: number; top: number; bottom: number; colour: string }
const centre = (cell: CalendarCell): number => cell.x + cell.width / 2

/** Read the printed date grid, not the PDF text stream order. Merged month
 * cells, a separate calendar-week column and wrapped descriptions vary by year. */
export function readCalendarGrid(cells: CalendarCell[], fills: Fill[], expected: string, fetchedAt: string): AcademicCalendar {
  const title = cells.map(cell => cell.text).join(' ')
  const match = title.match(/Xi['’]an Jiaotong[-– ]Liverpool University\s+(20\d{2})\s*[-–/]\s*(20\d{2})\s+Academic Calendar\s*\(STUDENT\)/i)
  if (!match || +match[1] + 1 !== +match[2] || academicYear(+match[1]) !== expected) throw Error('Unexpected student calendar')
  const headers = [/^mon$/i, /^tues?$/i, /^wed$/i, /^thur?s?$/i, /^fri$/i, /^sat$/i, /^sun$/i].map(re => {
    const header = cells.find(cell => re.test(cell.text))
    if (!header) throw Error('Missing weekday column')
    return header
  })
  const pitch = (centre(headers[6]) - centre(headers[0])) / 6
  const columns = headers.map(header => cells.filter(cell =>
    cell.y < header.y && Math.abs(centre(cell) - centre(header)) < pitch * 0.48 && /^\d{1,2}$/.test(cell.text)
  ).sort((a,b) => b.y - a.y))
  const size = columns[0].length
  if (size < 50 || size > 54 || columns.some(column => column.length !== size)) throw Error('Incomplete calendar')
  const rows = columns[0].map((monday, i) => {
    const dates = columns.map(column => column[i])
    if (dates.some(d => Math.abs(d.y - monday.y) > monday.height * 0.4)) throw Error('Misaligned calendar')
    const top = ((columns[0][i - 1]?.y ?? headers[0].y) + monday.y) / 2
    const bottom = ((columns[0][i + 1]?.y ?? (monday.y - 1.6 * monday.height)) + monday.y) / 2
    const description = cells.filter(cell => cell.x > centre(headers[6]) + pitch * 0.42 && cell.y > bottom && cell.y <= top)
      .sort((a,b) => b.y - a.y || a.x - b.x).map(cell => cell.text).join(' ')
    return { dates, description }
  })

  // Find the unique Monday that makes every printed date agree, including
  // month boundaries, leap days, the new year and any August lead-in.
  const candidates: number[] = []
  for (let first = Date.UTC(+match[1], 7, 1); first < Date.UTC(+match[1], 8, 16); first += day) {
    if (new Date(first).getUTCDay() !== 1) continue
    if (rows.every(({ dates }, i) => dates.every((cell, j) => new Date(first + (7*i + j)*day).getUTCDate() === +cell.text))) candidates.push(first)
  }
  if (candidates.length !== 1) throw Error('Unrecognised calendar date sequence')
  const date = (index: number): string => iso(candidates[0] + index * day)
  const topmost = [...fills].reverse()
  const colourAt = (x: number, y: number): string | undefined =>
    topmost.find(f => x > f.left && x < f.right && y > f.bottom && y < f.top)?.colour
  // A description such as "Week 3; Mid-Autumn Festival" doesn't tell us
  // which day is closed. Match the date cell fill to the printed colour key.
  const closureColours = [/^National holidays?$/i, /^University closure days?$/i].map(re => {
    const label = cells.find(cell => re.test(cell.text) && cell.y < rows.at(-1)!.dates[0].y)
    const colour = label && colourAt(label.x - pitch / 2, label.y + label.height * 0.35)
    if (!colour || colour === '#ffffff' || colour === '#000000') throw Error('Missing calendar legend')
    return colour
  })
  if (closureColours[0] === closureColours[1]) throw Error('Ambiguous calendar legend')
  const weeks: string[][] = []
  const closed: string[] = []
  const examWeeks: string[] = []
  for (const [i, row] of rows.entries()) {
    const monday = date(i * 7)
    const label = row.description.match(/\bWeek\s+(\d{1,2})\b/i)
    if (label && +label[1] > 0) {
      if (+label[1] === 1) weeks.push([])
      const term = weeks.at(-1)
      if (!term || term.length + 1 !== +label[1]) throw Error('Discontinuous teaching weeks')
      term.push(monday)
    }
    if (/\b(?:examinations?|exams?)\b/i.test(row.description)) examWeeks.push(monday)
    row.dates.forEach((cell, j) => {
      const fill = colourAt(centre(cell), cell.y + cell.height * 0.35)
      if (fill && closureColours.includes(fill)) closed.push(date(i * 7 + j))
    })
  }
  if (weeks.length !== 2 || weeks.some(term => term.length < 8 || term.length > 24) ||
      !closed.length || !examWeeks.some(week => week < weeks[1][0]) || !examWeeks.some(week => week >= weeks[1][0])) {
    throw Error('Incomplete academic year')
  }
  return { year: expected, terms: [
    { from: date(0), until: iso(Date.parse(weeks[1][0]) - day), weeks: weeks[0] },
    { from: weeks[1][0], until: date(7 * size - 1), weeks: weeks[1] }
  ], closed, examWeeks, fetchedAt }
}

export async function parseStudentCalendar(bytes: Uint8Array, year: string, fetchedAt: string): Promise<AcademicCalendar> {
  const { getDocument, OPS } = await import('unpdf/pdfjs')
  const task = getDocument({ data: bytes, disableFontFace: true, stopAtErrors: true, verbosity: 0, maxImageSize: 0 })
  try {
    const pdf = await task.promise
    if (pdf.numPages !== 1) throw Error('Unexpected calendar layout')
    const page = await pdf.getPage(1)
    const { items } = await page.getTextContent()
    const cells = items.flatMap(item => 'str' in item && item.str.trim() ? [{
      text: item.str.trim(), x: item.transform[4], y: item.transform[5], width: item.width, height: item.height
    }] : [])
    const { fnArray, argsArray } = await page.getOperatorList()
    const fills: Fill[] = []
    let colour = ''
    for (let i = 0; i < fnArray.length; i++) {
      const args = argsArray[i]
      if (fnArray[i] === OPS.setFillRGBColor) colour = args[0]
      // PDF.js supplies the bounding box of each filled path. The university
      // exports contiguous blocks of coloured cells as single rectangles.
      if (fnArray[i] !== OPS.constructPath || (args[0] !== OPS.fill && args[0] !== OPS.eoFill) || !args[2]) continue
      const [left, bottom, right, top] = args[2]
      if (right - left > 2 && top - bottom > 2) fills.push({ left, bottom, right, top, colour })
    }
    return readCalendarGrid(cells, fills, year, fetchedAt)
  } finally {
    await task.destroy()
  }
}
