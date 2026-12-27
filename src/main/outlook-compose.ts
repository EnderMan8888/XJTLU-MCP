import { t } from '../shared/i18n/index.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserWindow, type Session } from 'electron'
import type { UploadFile } from '../infrastructure/upload-file'
import { outlookComposeScript, type ComposeStep } from '../providers/outlook-compose'
import { MailError } from '../providers/outlook-mail'
import { mailOrigins } from '../security/mail-navigation'
import { OUTLOOK_SEND_CONFIRM_MS, type OutgoingMail } from '../shared/mail'

interface ComposeOptions {
  session: Session
  origin: string
  signal: AbortSignal
  deadline: number
  authorize(): void
  confirmSent(since: number): Promise<boolean>
}

export async function sendWithOutlookPage(message: OutgoingMail, attachments: UploadFile[], options: ComposeOptions): Promise<void> {
  const { origin, session, signal, deadline, authorize, confirmSent } = options
  const unavailable = (message = '未能打开 Outlook 写信页，请重新连接邮箱。') => new MailError('mail_compose_unavailable', message)
  const unknown = () => new MailError('delivery_unknown', 'Outlook 未确认发送。请先核对已发送邮件、发件箱和草稿，避免重复发送。')
  const loginNeeded = () => new MailError('not_connected', 'Outlook 写信页要求重新登录，请在桌面应用连接邮箱。')
  const attachmentUnverified = () => new MailError('mail_attachment_unverified', '未能核对 Outlook 页面上的全部附件。请在 Outlook 检查草稿。')
  const recipientUnverified = () => new MailError('mail_recipient_unverified', '未能在 Outlook 写信页核对全部收件人，请检查邮件地址。')
  if (!mailOrigins.includes(origin)) throw loginNeeded()
  authorize()

  const window = new BrowserWindow({ title: t('西浦邮箱 · Outlook 写信'), width: 1180, height: 820, show: false, autoHideMenuBar: true,
    webPreferences: { session, nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  const contents = window.webContents
  let blocked = false
  let submitted = false
  const isMailPage = (target: string) => {
    const url = URL.parse(target)
    return !!url && url.origin === origin && !url.username && !url.password && /^\/owa(?:\/|$)/i.test(url.pathname)
  }
  contents.on('will-navigate', event => { if (!isMailPage(event.url)) { blocked = true; event.preventDefault() } })
  contents.on('will-redirect', event => { if (event.isMainFrame && !isMailPage(event.url)) { blocked = true; event.preventDefault() } })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const close = () => { if (!window.isDestroyed()) window.destroy() }
  signal.addEventListener('abort', close, { once: true })

  const execute = async (step: ComposeStep): Promise<string> => {
    signal.throwIfAborted()
    if (step.kind !== 'status') authorize()
    if (blocked || !isMailPage(contents.getURL())) throw loginNeeded()
    if (step.kind === 'send') {
      if (Date.now() + OUTLOOK_SEND_CONFIRM_MS >= deadline) throw new MailError('mail_compose_timeout', 'Outlook 写信准备超时，邮件未发出。')
      submitted = true
    }
    const result: unknown = await contents.executeJavaScriptInIsolatedWorld(1006, [{ code: outlookComposeScript(origin, step) }])
    if (step.kind === 'send' && typeof result === 'string' && result !== 'clicked') submitted = false
    return typeof result === 'string' ? result : 'unknown'
  }
  const typeText = async (text: string) => {
    authorize()
    if (blocked || !isMailPage(contents.getURL())) throw loginNeeded()
    await contents.debugger.sendCommand('Input.insertText', { text })
  }
  const waitFor = async (step: ComposeStep, milliseconds: number, retryStates = ['waiting']): Promise<string> => {
    const until = Date.now() + milliseconds
    let state = await execute(step)
    while (retryStates.includes(state) && Date.now() < until) {
      await delay(150, undefined, { signal })
      state = await execute(step)
    }
    return state
  }

  try {
    const loadTimer = new AbortController()
    try {
      await Promise.race([window.loadURL(`${origin}/owa/`), delay(10_000, undefined, { signal: loadTimer.signal }).then(() => { throw unavailable() })])
    } finally { loadTimer.abort() }
    if (await waitFor({ kind: 'open' }, 5000) !== 'opened' || await waitFor({ kind: 'inspect' }, 5000) !== 'ready') {
      throw unavailable('无法识别 Outlook 的空白写信页，请在 Outlook 核对。')
    }

    contents.debugger.attach('1.3')
    const fields = { to: [], cc: [], bcc: [] } as Record<'to' | 'cc' | 'bcc', string[]>
    for (const field of ['to', 'cc', 'bcc'] as const) {
      if (field === 'bcc' && message.bcc?.length && await waitFor({ kind: 'show-bcc' }, 2000) !== 'ready') {
        throw unavailable('Outlook 写信页没有打开密件抄送栏。')
      }
      for (const address of message[field] ?? []) {
        if (await waitFor({ kind: 'recipient', field }, 2000) !== 'focused') throw unavailable('Outlook 写信页的收件人栏不可用。')
        await typeText(address)
        fields[field].push(address)
        if (await waitFor({ kind: 'check-recipients', fields }, 550) === 'ready') continue
        await execute({ kind: 'commit-recipient', field, address })
        if (await waitFor({ kind: 'check-recipients', fields }, 4200) !== 'ready') {
          throw recipientUnverified()
        }
      }
    }
    if (await waitFor({ kind: 'subject' }, 2000) !== 'focused') throw unavailable('无法填写 Outlook 的主题。')
    if (message.subject) await typeText(message.subject)
    if (await waitFor({ kind: 'body' }, 2000) !== 'focused') throw unavailable('无法填写 Outlook 的正文。')
    if (message.body) await typeText(message.body)
    else await execute({ kind: 'clear-body' })
    contents.debugger.detach()
    if (attachments.length) {
      const files = attachments.map(({ name, bytes }) => ({ name, content: bytes.toString('base64') }))
      if (await execute({ kind: 'attach', files }) !== 'attached') throw attachmentUnverified()
    }
    const since = Date.now()
    const clicked = await waitFor(
      { kind: 'send', message: { ...fields, subject: message.subject, body: message.body }, names: attachments.map(file => file.name) },
      attachments.length ? 12_000 : 3_000, ['waiting', 'attachment-pending', 'send-button-unavailable', 'subject-unverified', 'body-unverified', 'recipients-unverified']
    )
    switch (clicked) {
      case 'clicked': break
      case 'attachment-pending': throw attachmentUnverified()
      case 'subject-unverified': throw new MailError('mail_subject_unverified', 'Outlook 写信页的主题与请求不一致，邮件未发出。')
      case 'body-unverified': throw new MailError('mail_body_unverified', 'Outlook 写信页的正文与请求不一致，邮件未发出。')
      case 'recipients-unverified': throw recipientUnverified()
      case 'send-button-unavailable': throw new MailError('mail_send_button_unavailable', 'Outlook 写信页的发送按钮不可用，邮件未发出。')
      case 'compose-dialog-open': throw new MailError('mail_compose_dialog_open', 'Outlook 写信页弹出了确认窗口，邮件未发出。')
      default: throw unavailable('Outlook 写信页尚未就绪，邮件未发出。')
    }

    // Outlook on the web can keep the draft pending for a 30-second Undo Send window.
    const clickedAt = Date.now()
    const until = clickedAt + OUTLOOK_SEND_CONFIRM_MS
    let nextLookup = Date.now()
    do {
      // A page notification can appear before Outlook's Undo Send period ends.
      if (Date.now() - clickedAt >= 32_000 && await execute({ kind: 'status' }) === 'sent') return
      if (Date.now() >= nextLookup) {
        if (await confirmSent(since)) return
        nextLookup = Date.now() + 3000
      }
      await delay(500, undefined, { signal })
    } while (Date.now() < until)
    throw unknown()
  } catch (error) {
    if (submitted) throw unknown()
    if (blocked) throw loginNeeded()
    if (error instanceof MailError) throw error
    if (signal.aborted) authorize()
    throw unavailable()
  } finally {
    signal.removeEventListener('abort', close)
    close()
  }
}
