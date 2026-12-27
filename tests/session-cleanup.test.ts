import { it } from 'node:test'
import assert from 'node:assert/strict'
import { newSchoolAccount, type CredentialStatus } from '../src/shared/credentials.ts'
import { SessionCleanup } from '../src/services/session-cleanup.ts'
import { AutoRelogin } from '../src/services/auto-relogin.ts'

it('preserves a session on password removal but never assumes the next account owns it', () => {
  const account = (username: string | null): CredentialStatus => ({ username, saved: !!username, available: true, message: '' })
  assert.equal(newSchoolAccount(account('one'), account('one')), false)
  assert.equal(newSchoolAccount(account('one'), account(null)), false)
  assert.equal(newSchoolAccount(account(null), account('two')), true)
  assert.equal(newSchoolAccount(account('one'), account('two')), true)
})

it('waits for one storage cleanup and retries a failure before a new login', async () => {
  let count = 0
  const cleanup = new SessionCleanup(async () => { if (++count === 1) throw Error('busy') })
  assert.equal(cleanup.required, false)
  const first = cleanup.clear()
  assert.equal(cleanup.required, true)
  assert.equal(cleanup.clear(), first)
  await assert.rejects(first, /busy/)
  assert.equal(cleanup.required, true)
  await Promise.all([cleanup.clear(), cleanup.clear()])
  assert.equal(cleanup.required, false)
  assert.equal(count, 2)
})

it('ignores late data from the previous account on both direct reads and recovered reads', async () => {
  let phase: 'connected' | 'expired' = 'connected'
  const service = { phase: () => phase, connect: async () => { phase = 'connected' } }
  const login = new AutoRelogin({ ams: service, library: service, lmc: service, ebridge: service }, () => true)
  const late = async () => { login.cancelPending(); return 'previous account' }
  assert.equal(await login.read('library', late), undefined)
  phase = 'expired'
  assert.equal(await login.read('library', async () => 'unused', late), undefined)
  assert.equal(await login.read('library', async () => 'new account'), 'new account')
})
