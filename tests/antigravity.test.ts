import { it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectAntigravityAgent, installAntigravity, uninstallAntigravity } from '../src/main/antigravity.ts'

it('Antigravity install merges mcpServers.xjtlu, handles empty config, preserves others, and uninstalls cleanly', async t => {
  const token = 'a'.repeat(64)
  const root = await mkdtemp(join(tmpdir(), 'antigravity-install-'))
  const previous = process.env.ANTIGRAVITY_CONFIG_DIR
  process.env.ANTIGRAVITY_CONFIG_DIR = root
  t.after(async () => {
    if (previous === undefined) delete process.env.ANTIGRAVITY_CONFIG_DIR
    else process.env.ANTIGRAVITY_CONFIG_DIR = previous
    await rm(root, { recursive: true, force: true })
  })

  const configPath = join(root, 'mcp_config.json')
  const empty = await inspectAntigravityAgent(token)
  assert.equal(empty.installation, 'not-installed')
  assert.equal(empty.removable, false)

  // Antigravity may initialize a 0-byte mcp_config.json before any server is configured.
  await writeFile(configPath, '', 'utf8')
  assert.equal((await inspectAntigravityAgent(token)).installation, 'not-installed')
  await installAntigravity(token)
  const installedText = await readFile(configPath, 'utf8')
  const installed: any = JSON.parse(installedText)
  assert.deepEqual(installed, {
    mcpServers: {
      xjtlu: {
        url: 'http://127.0.0.1:39527/mcp',
        headers: { Authorization: `Bearer ${token}` }
      }
    }
  })
  assert.ok(!(await readdir(root)).includes('mcp_config.json.bak-before-xjtlu'))
  assert.deepEqual(await inspectAntigravityAgent(token), {
    installation: 'installed',
    pairing: 'paired',
    locations: [{ label: '配置文件', path: configPath }],
    removable: true
  })
  assert.equal((await inspectAntigravityAgent('')).pairing, 'stored')

  // Repeated install is idempotent.
  await installAntigravity(token)
  assert.equal(await readFile(configPath, 'utf8'), installedText)

  // Key rotation marks pairing outdated until re-installed.
  const rotated = 'b'.repeat(64)
  assert.equal((await inspectAntigravityAgent(rotated)).pairing, 'outdated')
  await installAntigravity(rotated)
  assert.equal((await inspectAntigravityAgent(rotated)).pairing, 'paired')

  // Preserves other MCP servers and top-level keys, and creates a backup on first merge of non-empty config.
  await writeFile(configPath, '\uFEFF' + JSON.stringify({
    mcpServers: { other: { url: 'https://example.invalid/mcp' } },
    extras: { keep: true }
  }), 'utf8')
  await installAntigravity(token)
  const merged: any = JSON.parse(await readFile(configPath, 'utf8'))
  assert.deepEqual(merged.mcpServers.other, { url: 'https://example.invalid/mcp' })
  assert.equal(merged.mcpServers.xjtlu.headers.Authorization, `Bearer ${token}`)
  assert.deepEqual(merged.extras, { keep: true })
  assert.ok((await readdir(root)).includes('mcp_config.json.bak-before-xjtlu'))

  // Uninstall removes only xjtlu and keeps other servers and fields.
  assert.equal(await uninstallAntigravity(), true)
  assert.deepEqual(JSON.parse(await readFile(configPath, 'utf8')), {
    mcpServers: { other: { url: 'https://example.invalid/mcp' } },
    extras: { keep: true }
  })
  assert.equal((await inspectAntigravityAgent(token)).installation, 'not-installed')
  assert.equal(await uninstallAntigravity(), false)

  // Legacy serverUrl key is recognized for inspection and uninstall.
  await writeFile(configPath, JSON.stringify({
    mcpServers: {
      xjtlu: {
        serverUrl: 'http://localhost:39527/mcp',
        headers: { authorization: `Bearer ${token}` }
      }
    }
  }), 'utf8')
  const legacy = await inspectAntigravityAgent(token)
  assert.equal(legacy.installation, 'installed')
  assert.equal(legacy.pairing, 'paired')
  assert.equal(legacy.removable, true)
  assert.equal(await uninstallAntigravity(), true)

  await writeFile(configPath, JSON.stringify({ mcpServers: { xjtlu: { url: 'http://localhost:39527/mcp', disabled: true } } }))
  const disabled = await inspectAntigravityAgent(token)
  assert.equal(disabled.installation, 'disabled')
  assert.equal(disabled.pairing, 'unpaired')

  // Foreign xjtlu entry is never overwritten or removed.
  for (const entry of [{ url: 'https://other.invalid/mcp' }, 'invalid entry', null,
    { url: 'https://other.invalid/mcp', serverUrl: 'http://localhost:39527/mcp' },
    { url: 'http://localhost:39527/mcp', serverUrl: 'https://other.invalid/mcp' }]) {
    const foreign = JSON.stringify({ mcpServers: { xjtlu: entry } })
    await writeFile(configPath, foreign, 'utf8')
    const conflict = await inspectAntigravityAgent(token)
    assert.equal(conflict.installation, 'partial')
    assert.equal(conflict.removable, false)
    await assert.rejects(() => installAntigravity(token), /同名连接器/)
    assert.equal(await uninstallAntigravity(), false)
    assert.equal(await readFile(configPath, 'utf8'), foreign)
  }

  // Invalid JSON or structure is rejected without overwriting.
  for (const invalid of ['{ broken', '{"mcpServers": []}']) {
    await writeFile(configPath, invalid, 'utf8')
    assert.equal((await inspectAntigravityAgent(token)).installation, 'unknown')
    await assert.rejects(() => installAntigravity(token), /无法解析/)
    await assert.rejects(() => uninstallAntigravity(), /无法解析/)
    assert.equal(await readFile(configPath, 'utf8'), invalid)
  }

  // Malformed key is rejected.
  await assert.rejects(() => installAntigravity('bad'), /访问密钥/)
})
