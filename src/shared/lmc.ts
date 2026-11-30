import type { ConnectionPhase } from './ams'

export const LMC_ORIGIN = 'https://core.xjtlu.edu.cn'
export const LMC_ASSIGNMENT_INTEGRITY_URL = 'https://ice.xjtlu.edu.cn/local/staticpage/view.php?page=submission-chinese'
export class LmcAssignmentDeclarationError extends Error {
  constructor() { super('请先在学校作业编辑页勾选提交声明，再重试上传。开启 Agent 作业提交权限后，也可按你的要求直接提交。') }
}
export interface LmcCourse { id: string; title: string; shortName: string }
export interface LmcAssignmentDates { opens: string | null; due: string | null }
export interface LmcActivity { id: string; title: string; section: string; type: string; fileType: string; downloadable: boolean; assignmentDates?: LmcAssignmentDates }
export interface LmcFile { id: string; name: string; path: string; extension: string }
export interface LmcFolder { files: LmcFile[]; fetchedAt: string | null; loading: boolean; issue: string | null }
export interface LmcModule { courseId: string; activities: LmcActivity[]; folders: Record<string, LmcFolder>; fetchedAt: string | null; loading: boolean; issue: string | null }
export const LMC_GRADE_COLUMNS = ['grade', 'range', 'percentage', 'weight', 'feedback', 'contributiontocoursetotal', 'rank', 'average', 'lettergrade'] as const
export type LmcGradeColumn = typeof LMC_GRADE_COLUMNS[number]
export interface LmcGradeRow {
  title: string
  kind: 'category' | 'total' | 'item'
  activityId: string | null
  values: Partial<Record<LmcGradeColumn, string | null>>
}
export interface LmcGradeReport {
  columns: { key: LmcGradeColumn; label: string }[]
  rows: LmcGradeRow[]
}
export interface LmcSubmissionAttempt {
  number: string | null
  status: string
  submittedAt: string | null
  lastModifiedAt?: string | null
  score: string | null
  scale: string | null
  scoreSource?: 'submission_page' | 'activity_page' | null
}
export interface LmcActivityResult {
  submissionStatus: string | null
  gradingStatus: string | null
  grade: string | null
  attempts: LmcSubmissionAttempt[]
  assessmentGrades?: string[]
}
export interface LmcReadSnapshot<T> { data: T | null; fetchedAt: string | null; loading: boolean; issue: string | null }
export const LMC_SUBMISSION_TYPES = ['assign', 'quiz', 'workshop'] as const
export interface LmcNotificationAttachment { fileId: string; name: string }
export interface LmcNotification { id: string; title: string; body: string; createdAt: string | null; read: boolean | null; source: string; hasSource: boolean; canListAttachments?: boolean; attachments?: LmcNotificationAttachment[] }
export interface LmcNotificationRange { notifications: LmcNotification[]; fetchedAt: string | null; complete: boolean; issue: string | null }
export function isSignInNotice(title: string): boolean {
  return title.trim().replace(/\s+/g, ' ').toLowerCase() === 'new sign in to your learning mall core account'
}
export interface LmcDownload { id: string; name: string; phase: 'preparing' | 'downloading' | 'completed' | 'cancelled' | 'error'; received: number; total: number; message: string }
export interface LmcAssignmentUpload { fileName: string; bytes: number; submitted: boolean | null; nextAction: string | null }
export interface LmcState {
  phase: ConnectionPhase
  message: string
  submitEnabled: boolean
  courses: LmcCourse[]
  coursesAt: string | null
  coursesComplete: boolean
  modules: Record<string, LmcModule>
  courseGrades: Record<string, LmcReadSnapshot<LmcGradeReport>>
  activityResults: Record<string, LmcReadSnapshot<LmcActivityResult>>
  notifications: LmcNotification[]
  notificationsAt: string | null
  unreadCount: number | null
  moreNotifications: boolean
  notificationsLoading: boolean
  downloads: LmcDownload[]
  issues: { courses: string | null; notifications: string | null }
}
export type LmcSource = { kind: 'home' } | { kind: 'course' | 'activity' | 'notification' | 'grades'; id: string }
export interface LmcBridge {
  getState(): Promise<LmcState>
  connect(): Promise<void>
  refresh(): Promise<void>
  showLogin(): Promise<void>
  disconnect(): Promise<void>
  setSubmitEnabled(enabled: boolean): Promise<void>
  openAssignmentIntegrityRequirements(): Promise<void>
  loadCourse(id: string): Promise<void>
  loadCourseGrades(id: string): Promise<void>
  loadActivityResult(id: string, refresh?: boolean): Promise<void>
  loadFolder(id: string): Promise<void>
  loadNotifications(more: boolean): Promise<void>
  loadNotificationAttachments(notificationId: string): Promise<LmcNotificationAttachment[] | null>
  download(id: string, notificationId?: string): Promise<void>
  cancelDownload(id: string): Promise<void>
  revealDownload(id: string): Promise<void>
  openSource(source: LmcSource): Promise<void>
  onState(listener: (state: LmcState) => void): () => void
}
export function initialLmcState(): LmcState {
  return { phase: 'idle', message: '连接 Learning Mall Core，查看课程资料和通知。', submitEnabled: false, courses: [], coursesAt: null, coursesComplete: false, modules: {}, courseGrades: {}, activityResults: {}, notifications: [], notificationsAt: null, unreadCount: null, moreNotifications: false, notificationsLoading: false, downloads: [], issues: { courses: null, notifications: null } }
}
