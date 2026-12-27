import type { EbridgeGradeModule } from '../ebridge.ts'
import type { LmcGradeColumn, LmcGradeRow } from '../lmc.ts'
import { english, msg, redactedText } from './index.ts'

// Only use these mappings for structured labels supplied by the portals.
// Leave free text (module titles, staff, feedback and announcements) intact.
const labels: Record<string, string> = {
  第一学期: 'Semester 1', 第二学期: 'Semester 2', 秋季学期: 'Autumn semester', 春季学期: 'Spring semester',
  全年: 'Full year', 第一学年: 'Year 1', 已注册: 'Enrolled', 已选课: 'Enrolled', 已退课: 'Withdrawn',
  必修: 'Compulsory', 必修课: 'Compulsory', 选修: 'Optional', 选修课: 'Optional',
  讲座: 'Lecture', 讲课: 'Lecture', 理论课: 'Lecture', 研讨课: 'Seminar', 辅导课: 'Tutorial', 实验: 'Lab',
  实验课: 'Lab', 习题课: 'Tutorial', 实践课: 'Practical', 工作坊: 'Workshop', 线上: 'Online', 线下: 'In person',
  考试: 'Exam', 期末考试: 'Final exam', 期中考试: 'Midterm exam', 补考: 'Resit', 平时作业: 'Coursework',
  周一: 'Monday', 周二: 'Tuesday', 周三: 'Wednesday', 周四: 'Thursday', 周五: 'Friday', 周六: 'Saturday', 周日: 'Sunday',
  进行中: 'In progress', 已关闭: 'Closed', 已逾期: 'Overdue', 重新开放: 'Reopened', 未完成: 'Incomplete',
  已提交待评分: 'Submitted for grading', 已提交待批改: 'Submitted for grading', 已提交等待评分: 'Submitted for grading',
  尚未提交任何作业: 'No submissions yet', 还没有提交作业: 'No submissions yet', 未批改: 'Not graded',
  尚未评分: 'Not graded', 待评分: 'Awaiting grading', 已批改: 'Graded', 已退回: 'Returned', '草稿（未提交）': 'Draft (not submitted)',
  '草稿(未提交)': 'Draft (not submitted)', 已通过: 'Passed', 未通过: 'Failed'
}
export function academicLabel(text: string): string
export function academicLabel(text: string | null | undefined): string | null | undefined
export function academicLabel(text: string | null | undefined): string | null | undefined {
  if (!text || !english()) return text
  return Object.hasOwn(labels, text) ? labels[text] : msg(text)
}

const headers: Record<LmcGradeColumn, string> = {
  grade: 'Grade', range: 'Range', percentage: 'Percentage', weight: 'Weight', feedback: 'Feedback',
  contributiontocoursetotal: 'Contribution to course total', rank: 'Rank', average: 'Average', lettergrade: 'Letter grade'
}
export function gradeHeading(column: {key: LmcGradeColumn; label: string}): string {
  return english() && /\p{Script=Han}/u.test(column.label) ? headers[column.key] : column.label
}

export function lmcGradeRow(row: LmcGradeRow): LmcGradeRow {
  if (!english()) return row
  const values = {...row.values}
  if (values.feedback) values.feedback = redactedText(values.feedback)
  return {...row, title: redactedText(row.title), values}
}

export function gradeLabels(row: EbridgeGradeModule): EbridgeGradeModule {
  if (!english()) return row
  return { ...row, title: redactedText(row.title), period: academicLabel(row.period), moduleType: academicLabel(row.moduleType),
    components: row.components.map(part => ({ ...part, title: redactedText(part.title), type: academicLabel(part.type) })) }
}
