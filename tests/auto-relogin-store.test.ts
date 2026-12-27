import { it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutoReloginStore } from '../src/infrastructure/auto-relogin-store.ts'
import { defaultAutoRelogin } from '../src/shared/auto-relogin.ts'

it('automatic re-login settings default off, save independently, and survive restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xjtlu-relogin-'))
  const file = join(directory, 'auto-relogin.json')
  t.after(async () => {
    await rm(file, { force: true })
    await rmdir(directory)
  })
  const store = new AutoReloginStore(directory)
  await store.load()
  assert.deepEqual(store.get(), defaultAutoRelogin)
  assert.equal(store.getConnectAllOnStartup(), false)
  assert.equal(store.getLanguage(), 'zh-CN')
  await Promise.all([
    store.set('lmc', true),
    store.setLanguage('en'),
    store.set('library', true),
    store.setConnectAllOnStartup(true),
    store.set('lmc', false),
    store.set('mail', true)
  ])

  const restored = new AutoReloginStore(directory)
  await restored.load()
  assert.deepEqual(restored.get(), { ...defaultAutoRelogin, library: true, mail: true })
  assert.equal(restored.getConnectAllOnStartup(), true)
  assert.equal(restored.getLanguage(), 'en')

  await writeFile(file, '{"lmc":true,"library":"true","connectAllOnStartup":"true","language":"invalid"}')
  await restored.load()
  assert.deepEqual(restored.get(), { ...defaultAutoRelogin, lmc: true })
  assert.equal(restored.getConnectAllOnStartup(), false)
  assert.equal(restored.getLanguage(), 'zh-CN')

  await restored.setConnectAllOnStartup(true)
  await restored.setLanguage('en')
  await writeFile(file, '{broken')
  await restored.load()
  assert.deepEqual(restored.get(), defaultAutoRelogin)
  assert.equal(restored.getConnectAllOnStartup(), false)
  assert.equal(restored.getLanguage(), 'zh-CN')
})
