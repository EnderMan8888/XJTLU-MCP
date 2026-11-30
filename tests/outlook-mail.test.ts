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
})

it('submits all recipient classes and requires an Exchange success response', async () => {
  const input = { to: ['to@example.com'], cc: ['cc@example.com'], bcc: ['bcc@example.com'], subject: 'Demo', body: 'Example' }
  const mail = new OutlookMail(async (action, payload) => {
    assert.equal(action, 'CreateItem')
    const { Body: body } = payload as { Body: { MessageDisposition: string; Items: Record<string, { EmailAddress: string }[]>[] } }
    assert.equal(body.MessageDisposition, 'SendAndSaveCopy')
    assert.deepEqual([body.Items[0].ToRecipients, body.Items[0].CcRecipients, body.Items[0].BccRecipients].map(list => list[0].EmailAddress),
      ['to@example.com', 'cc@example.com', 'bcc@example.com'])
    return success({})
  })
  await mail.send(input)
  const ambiguous = new OutlookMail(async () => ({}))
  await assert.rejects(() => ambiguous.send(input), { code: 'delivery_unknown' })
})

it('sends attachments only after Exchange confirms the file on the draft', async () => {
  const input = { to: ['to@example.com'], subject: 'Demo', body: 'Example' }
  const bytes = Buffer.from('sample')
  const attachment = { name: 'example.txt', bytes }
  const actions: string[] = []
  let uploadSucceeded = false
  const mail = new OutlookMail(async (action, payload) => {
    actions.push(action)
    const body = (payload as { Body: { MessageDisposition?: string; Items?: { Attachments: { Content: string }[] }[]; ItemIds?: { Id: string; ChangeKey: string }[] } }).Body
    if (action === 'CreateItem') {
      assert.equal(body.MessageDisposition, 'SaveOnly')
      assert.equal(body.Items?.[0].Attachments[0].Content, bytes.toString('base64'))
      return success({ Items: [item] })
    }
    if (action === 'GetItem') {
      const Attachments = uploadSucceeded ? [{ Name: attachment.name, Size: bytes.length }] : []
      return success({ Items: [{ ...item, ItemId: { ...item.ItemId, ChangeKey: 'fresh' }, Attachments }] })
    }
    assert.equal(action, 'SendItem')
    assert.equal(body.ItemIds?.[0].ChangeKey, 'fresh')
    return success({})
  })
  await assert.rejects(() => mail.send(input, [attachment]), { code: 'mail_attachment_unverified' })
  assert.deepEqual(actions.splice(0), ['CreateItem', 'GetItem'])
  uploadSucceeded = true
  await mail.send(input, [attachment])
  assert.deepEqual(actions, ['CreateItem', 'GetItem', 'SendItem'])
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
