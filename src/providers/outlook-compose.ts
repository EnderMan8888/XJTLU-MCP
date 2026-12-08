import type { OutgoingMail } from '../shared/mail.ts'

type RecipientField = 'to' | 'cc' | 'bcc'
type MessageFields = Pick<OutgoingMail, 'to' | 'cc' | 'bcc' | 'subject' | 'body'>
export type ComposeStep = { kind: 'open' | 'inspect' | 'show-bcc' | 'subject' | 'body' | 'clear-body' | 'status' }
  | { kind: 'recipient'; field: RecipientField }
  | { kind: 'commit-recipient'; field: RecipientField; address: string }
  | { kind: 'check-recipients'; fields: Pick<MessageFields, RecipientField> }
  | { kind: 'attach'; files: { name: string; content: string }[] }
  | { kind: 'send'; message: MessageFields; names: string[] }

export function outlookComposeScript(origin: string, step: ComposeStep): string {
  return `(${composeStep.toString()})(${JSON.stringify(origin)},${JSON.stringify(step)})`
}

function composeStep(origin: string, step: ComposeStep): string {
  if (location.origin !== origin || !/^\/owa(?:\/|$)/i.test(location.pathname)) return 'not-mail'
  const visible = (node: Element) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
  const usable = (node: HTMLElement) => visible(node) && !node.matches(':disabled,[disabled],[aria-disabled="true"]')
  const label = (node: Element) => [node.getAttribute('aria-label'), node.getAttribute('title'), node.getAttribute('placeholder')]
  const buttons = (root: ParentNode, pattern: RegExp) => Array.from(root.querySelectorAll<HTMLElement>('button,[role="button"]'))
    .filter(node => visible(node) && [...label(node), node.textContent?.trim()].some(value => typeof value === 'string' && pattern.test(value)))
  const single = <T extends Element>(nodes: T[]): T | undefined => nodes.length === 1 ? nodes[0] : undefined
  const input = (root: ParentNode, pattern: RegExp) => single(Array.from(root.querySelectorAll<HTMLInputElement>('input'))
    .filter(node => usable(node) && label(node).some(value => value && pattern.test(value))))
  const subject = input(document, /^(?:添加主题|新增主旨|主题、?|主旨|(?:add a )?subject[,\s]*)$/i)
  const editor = single(Array.from(document.querySelectorAll<HTMLElement>('[contenteditable="true"][role="textbox"]'))
    .filter(node => usable(node) && label(node).some(value => value && /^(?:邮件正文|郵件本文|邮件内容|(?:email |message )?body)$/i.test(value))))
  const sendLabel = /^(?:发送|傳送|Send)$/i

  if (step.kind === 'open') {
    if (subject || editor) return 'existing'
    const create = single(buttons(document, /^(?:新建|新邮件|撰写新邮件(?:\(N\))?|新增郵件|New(?: mail| message)?|Compose(?: new email)?(?: \(N\))?)$/i).filter(usable))
    if (!create) return 'waiting'
    create.click()
    return 'opened'
  }

  // Match the Outlook live region only, never use message or folder text as a receipt.
  if (step.kind === 'status') {
    const notices = Array.from(document.querySelectorAll('[role="status"][aria-live], [role="alert"][aria-live]'))
    return notices.some(node => /^(?:邮件已发送|已发送邮件[。.]|郵件已傳送|(?:your )?message (?:has been )?sent[.!]?)$/i.test(node.textContent?.trim() ?? '')) ? 'sent' : 'waiting'
  }

  if (!subject || !editor) return 'waiting'
  let root = subject.parentElement
  while (root && root !== document.body && (!root.contains(editor) || !buttons(root, sendLabel).length)) root = root.parentElement
  if (!root || root === document.body) return 'waiting'
  if (step.kind === 'inspect') return 'ready'

  const fields = {
    to: /^(?:收件人|收件者|To)$/i,
    cc: /^(?:抄送|副本|Cc)$/i,
    bcc: /^(?:密件抄送|密送|密件副本|Bcc)$/i
  }
  const plainText = (value: string) => value.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trimEnd()
  const bodyMatches = (expected: string) => {
    const selection = getSelection()
    if (!selection) return false
    const previous = selection.rangeCount ? selection.getRangeAt(0) : null
    const range = document.createRange()
    range.selectNodeContents(editor)
    // Chromium's innerText counts an extra newline for empty contenteditable blocks.
    selection.removeAllRanges()
    selection.addRange(range)
    const actual = selection.toString()
    selection.removeAllRanges()
    if (previous) selection.addRange(previous)
    return plainText(actual) === plainText(expected)
  }
  const recipientInput = (field: RecipientField) => input(root!, fields[field])
  const recipientWell = (field: RecipientField) => recipientInput(field)?.closest('._rw_w, [data-recipient-well]')
  const addr = (value: string) => value.toLowerCase()
  const verify = (requested: Pick<MessageFields, RecipientField>) => (['to', 'cc', 'bcc'] as const).every(field => {
    const expected = (requested[field] ?? []).map(addr).sort()
    const well = recipientWell(field)
    if (recipientInput(field)?.value.trim()) return false
    const chips = Array.from(well?.querySelectorAll('._rw_l,[data-recipient-chip]') ?? []).filter(visible)
    if (chips.length !== expected.length) return false
    const tokens = chips.flatMap(chip => [chip, ...Array.from(chip.querySelectorAll('[title],[aria-label],[data-emailaddress]'))])
      .filter(node => visible(node) && !node.matches('input,textarea'))
    const addresses = new Set(tokens.flatMap(node => [...label(node), node.getAttribute('data-emailaddress')]
      .flatMap(value => value?.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z0-9-]+/gi) ?? []).map(addr)))
    // Campus Outlook often renders a resolved chip as a display name. Its
    // same-origin profile photo carries the resolved SMTP address.
    for (const image of chips.flatMap(chip => Array.from(chip.querySelectorAll<HTMLImageElement>('img[src]')))) {
      const photo = URL.parse(image.src)
      if (photo?.origin === origin && /^\/owa\/service\.svc\/s\/GetPersonaPhoto$/i.test(photo.pathname)) {
        const email = photo.searchParams.get('email')
        if (email) addresses.add(addr(email))
      }
    }
    return addresses.size === expected.length && expected.every(email => addresses.has(email))
  })

  if (step.kind === 'show-bcc') {
    if (recipientInput('bcc')) return 'ready'
    const button = single(buttons(root, /^(?:显示密件抄送|顯示密件副本|Show Bcc|Bcc)$/i).filter(usable))
    if (!button) return 'waiting'
    button.click()
    return 'ready'
  }
  if (step.kind === 'recipient') {
    const node = recipientInput(step.field)
    if (!node || !recipientWell(step.field)) return 'waiting'
    if (node.value) return 'unverified'
    node.focus()
    return document.activeElement === node ? 'focused' : 'waiting'
  }
  if (step.kind === 'commit-recipient') {
    const node = recipientInput(step.field)
    if (node && document.activeElement === node && addr(node.value.trim()) === addr(step.address)) subject.focus()
    return 'waiting'
  }
  if (step.kind === 'check-recipients') return verify(step.fields) ? 'ready' : 'waiting'
  if (step.kind === 'subject') {
    if (subject.value) return 'unverified'
    subject.focus()
    return document.activeElement === subject ? 'focused' : 'waiting'
  }
  if (step.kind === 'body') {
    editor.focus()
    const range = document.createRange()
    range.selectNodeContents(editor)
    const selection = getSelection()
    if (!selection || document.activeElement !== editor) return 'waiting'
    selection.removeAllRanges()
    selection.addRange(range)
    return 'focused'
  }
  if (step.kind === 'clear-body') {
    if (document.activeElement === editor && getSelection()?.containsNode(editor.firstChild ?? editor)) document.execCommand('delete')
    return 'ready'
  }
  if (step.kind === 'attach') {
    const fileInput = single(Array.from(root.querySelectorAll<HTMLInputElement>('input[type="file"]')).filter(node => !node.accept && !node.disabled))
    if (!fileInput || (step.files.length > 1 && !fileInput.multiple)) return 'waiting'
    const transfer = new DataTransfer()
    for (const file of step.files) {
      const bytes = Uint8Array.from(atob(file.content), character => character.charCodeAt(0))
      transfer.items.add(new File([bytes], file.name))
    }
    fileInput.files = transfer.files
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    return 'attached'
  }
  if (step.kind !== 'send') return 'waiting'
  if (subject.value !== step.message.subject) return 'subject-unverified'
  if (!bodyMatches(step.message.body)) return 'body-unverified'
  if (!verify(step.message)) return 'recipients-unverified'
  const attachmentLabels = Array.from(root.querySelectorAll<HTMLElement>('[title],[aria-label],[data-filename]'))
    .filter(node => visible(node) && !editor.contains(node) && !node.closest('._rw_w,[data-recipient-well]'))
    .flatMap(node => [...label(node), node.getAttribute('data-filename')])
  if (step.names.some(name => !attachmentLabels.some(value => value?.normalize('NFC') === name.normalize('NFC')))) return 'attachment-pending'
  if (Array.from(root.querySelectorAll('[role="progressbar"],[aria-busy="true"]')).some(visible)) return step.names.length ? 'attachment-pending' : 'waiting'
  const send = single(buttons(root, sendLabel))
  if (!send || !usable(send)) return 'send-button-unavailable'
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return 'compose-dialog-open'
  send.click()
  return 'clicked'
}
