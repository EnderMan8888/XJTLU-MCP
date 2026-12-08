import { it } from 'node:test'
import assert from 'node:assert/strict'
import { OutlookMail } from '../src/providers/outlook-mail.ts'

const item = { ItemId: { Id: 'mail-demo', ChangeKey: 'unused' }, Subject: 'Demo', IsRead: false, Preview: 'Not in the result' }
const success = (data: object) => ({ Body: { ResponseMessages: { Items: [{ ResponseClass: 'Success', ResponseCode: 'NoError', ...data }] } } })

it('projects Exchange lists and details, retaining false and empty values', async () => {
  const mail = new OutlookMail(async action => action === 'FindItem'
    ? success({ RootFolder: { Items: [item], IncludesLastItemInRange: false, TotalItemsInView: 25, IndexedPagingOffset: 21 } })
    : success({ Items: [{ ...item, Body: { BodyType: 'Text', Value: '' } }] }))
  const page = await mail.list('inbox', 20, 1)
  assert.equal(page.nextOffset, 21)
  assert.equal(page.messages[0].isRead, false)
  assert.equal(page.messages[0].id, 'mail-demo')
  assert.doesNotMatch(JSON.stringify(page), /ChangeKey|Preview|unused/)
  assert.equal((await mail.get('mail-demo')).body, '')
  const malformed = new OutlookMail(async () => success({ RootFolder: { TotalItemsInView: 5, IncludesLastItemInRange: true } }))
  await assert.rejects(() => malformed.list('inbox', 0, 20), { code: 'mail_invalid_response' })
  assert.deepEqual(await malformed.list('inbox', 5, 20), { folder: 'inbox', messages: [], total: 5, nextOffset: null })
  const mixed = new OutlookMail(async () => success({ RootFolder: {
    Items: [item, { ItemId: { Id: 'other-item', ChangeKey: null }, From: { Mailbox: null }, IsRead: false }],
    IncludesLastItemInRange: true, TotalItemsInView: 2, IndexedPagingOffset: null
  } }))
  const mixedPage = await mixed.list('sentitems', 0, 20)
  assert.equal(mixedPage.messages.length, 2)
  assert.deepEqual(mixedPage.messages[1], { id: 'other-item', subject: '', from: null, receivedAt: null, sentAt: null, isRead: false, hasAttachments: null })
})

it('recovers an unreadable full Sent Items page without skipping messages', async () => {
  const messages = Array.from({ length: 35 }, (_, i) => ({ ...item, ItemId: { Id: `mail-${i}` } }))
  const requests: [number, number][] = []
  const mail = new OutlookMail(async (_action, payload) => {
    const { Offset: offset, MaxEntriesReturned: limit } = (payload as { Body: { Paging: { Offset: number; MaxEntriesReturned: number } } }).Body.Paging
    requests.push([offset, limit])
    const items = messages.slice(offset, offset + limit)
    return success({ RootFolder: { Items: items, TotalItemsInView: messages.length, IncludesLastItemInRange: items.length < limit ? true : undefined } })
  })
  const first = await mail.list('sentitems', 0, 20)
  assert.equal(first.nextOffset, 20)
  assert.equal(first.messages.length, 20)
  const last = await mail.list('sentitems', first.nextOffset!, 15)
  assert.equal(last.nextOffset, null)
  assert.deepEqual([...first.messages, ...last.messages].map(message => message.id), messages.map(message => message.ItemId.Id))
  assert.deepEqual(requests, [[0, 20], [0, 100], [20, 15], [20, 100]])
})

it('stops at the known total when the final page fills exactly and Exchange reports more', async () => {
  const mail = new OutlookMail(async () => success({ RootFolder: { Items: [item], TotalItemsInView: 35, IndexedPagingOffset: 35, IncludesLastItemInRange: false } }))
  assert.equal((await mail.list('sentitems', 34, 1)).nextOffset, null)
})

it('keeps the Exchange response code for rejected mailbox reads', async () => {
  const mail = new OutlookMail(async () => success({ ResponseClass: 'Error', ResponseCode: 'ErrorInvalidOperation' }))
  await assert.rejects(() => mail.list('sentitems', 0, 20), { code: 'mail_rejected', message: /ErrorInvalidOperation/ })
})

it('identifies the signed-in Inbox and requests HTML only for a formatted message', async () => {
  const requests: string[] = []
  const mail = new OutlookMail(async (action, payload) => {
    const body = (payload as { Body: { ItemShape?: { BodyType: string }; FolderIds?: { Id: string }[] } }).Body
    if (action === 'GetFolder') {
      assert.equal(body.FolderIds?.[0].Id, 'inbox')
      return success({ Folders: [{ FolderId: { Id: 'synthetic-folder-id' } }] })
    }
    const type = body.ItemShape?.BodyType
    requests.push(type ?? '')
    return success({ Items: [{ ...item, Body: { BodyType: type, Value: type === 'HTML' ? '<p><b>Demo</b></p>' : 'Demo' } }] })
  })
  assert.equal(await mail.inboxId(), 'synthetic-folder-id')
  assert.equal((await mail.get('mail-demo', 'HTML')).bodyType, 'html')
  assert.equal((await mail.get('mail-demo')).bodyType, 'text')
  assert.deepEqual(requests, ['HTML', 'Text'])
})
