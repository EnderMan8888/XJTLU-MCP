import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import { cleanAgentVersion, compareAgentVersion } from '../src/shared/agent-version.ts'
import { inspectMimoAgent, uninstallMimo } from '../src/main/mimo-code.ts'

it('compares the installed plugin to a stable release without guessing unknown versions', () => {
  assert.equal(compareAgentVersion('3.9.1', '3.10.0'), 'older')
  assert.equal(compareAgentVersion('v3.10.0', '3.9.1'), 'newer')
  assert.equal(compareAgentVersion('3.5.0-beta.2', '3.5.0'), 'older')
  assert.equal(compareAgentVersion('3.5.0+build.45', '3.5.0'), 'current')
  assert.equal(compareAgentVersion('4.0.0', '3.5.0'), 'newer')
  for (const invalid of [undefined, 'local', '2.3', '1.2.3/invalid', '1.2.3' + 'a'.repeat(99)]) {
    assert.equal(cleanAgentVersion(invalid), undefined)
    assert.equal(compareAgentVersion(invalid, '3.5.0'), 'unknown')
  }
})

it('reads MiMo registration, disabled status and manual pairing independently, preserving foreign configuration', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xjtlu-mimo-'))
  const registry = join(root, 'Xiaomi MiMo', 'extensions.json')
  const original = { APPDATA: process.env.APPDATA, MIMOCODE_CONFIG_DIR: process.env.MIMOCODE_CONFIG_DIR }
  t.after(async () => {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  process.env.APPDATA = root
  process.env.MIMOCODE_CONFIG_DIR = root
  await mkdir(join(root, 'Xiaomi MiMo'))
  const token = 'd'.repeat(64)
  const config = join(root, 'mimocode.jsonc')
  const other = { id: 'third-party', enabled: true }
  const own = { id: 'XJTLU-MCP', origin: 'local', placements: { mcpKeys: ['xjtlu'] }, version: '3.10.0', enabled: false }
  const entry = { type: 'remote', url: 'http://127.0.0.1:39527/mcp', headers: { Authorization: 'Bearer ' + token } }
  await writeFile(config, '// keep this\n' + JSON.stringify({ mcp: { xjtlu: entry, other: {} } }))
  await writeFile(registry, JSON.stringify({ extensions: [own, other] }))
  const disabled = await inspectMimoAgent(token, '3.9.0')
  assert.equal(disabled.installation, 'disabled')
  assert.equal(disabled.pairing, 'paired')
  assert.equal(disabled.version, own.version)
  await writeFile(registry, JSON.stringify({ extensions: [{ ...own, enabled: true }, other] }))
  const installed = await inspectMimoAgent('b'.repeat(64), '3.9.0')
  assert.equal(installed.pairing, 'outdated')
  assert.doesNotMatch(installed.detail ?? '', /可更新/)
  await uninstallMimo()
  assert.deepEqual(JSON.parse(await readFile(registry, 'utf8')).extensions, [other])
  assert.match(await readFile(config, 'utf8'), /keep this[\s\S]*other/)
  const foreign = JSON.stringify({ extensions: [{ ...own, origin: 'external' }, other] })
  await writeFile(registry, foreign)
  assert.equal((await inspectMimoAgent(token, '3.9.0')).conflict, true)
  await uninstallMimo()
  assert.equal(await readFile(registry, 'utf8'), foreign)
})
