import { copyFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { AgentInstallStatus, CodexPairingStatus } from '../shared/mcp.ts'
import { MCP_PORT } from '../mcp/server.ts'
import { isCampusConnector, isRecord, readAgentConfig, writeAgentConfig } from './agent-config.ts'

// Antigravity (App, IDE, CLI) reads global MCP servers from ~/.gemini/config/mcp_config.json.
// ANTIGRAVITY_CONFIG_DIR overrides the directory for isolated tests.
const serverName = 'xjtlu'
const endpoint = `http://127.0.0.1:${MCP_PORT}/mcp`

function configDir(): string {
  return process.env.ANTIGRAVITY_CONFIG_DIR?.trim() || join(homedir(), '.gemini', 'config')
}

function configPath(): string {
  return join(configDir(), 'mcp_config.json')
}

export function antigravityConfigEntry(token: string, url = endpoint): { url: string; headers: { Authorization: string } } {
  return {
    url,
    headers: { Authorization: `Bearer ${token}` }
  }
}

function isAntigravityCampusConnector(value: unknown): value is Record<string, unknown> {
  if (isCampusConnector(value)) return true
  return isRecord(value) && (value.serverUrl === `http://127.0.0.1:${MCP_PORT}/mcp`
    || value.serverUrl === `http://localhost:${MCP_PORT}/mcp`)
}

function parseConfig(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

type ReadResult = { kind: 'ok'; value: Record<string, unknown>; original: string } | { kind: 'missing' } | { kind: 'invalid' }

async function readConfig(path = configPath()): Promise<ReadResult> {
  try {
    const original = await readAgentConfig(path)
    if (original === undefined) return { kind: 'missing' }
    // Antigravity may initialize an empty 0-byte mcp_config.json before any server is added.
    const trimmed = original.replace(/^\uFEFF/, '').trim()
    if (!trimmed) return { kind: 'ok', value: {}, original }
    const value = parseConfig(trimmed)
    return value && (value.mcpServers === undefined || isRecord(value.mcpServers))
      ? { kind: 'ok', value, original } : { kind: 'invalid' }
  } catch { return { kind: 'invalid' } }
}

function entryOf(config: Record<string, unknown>): unknown {
  const servers = config.mcpServers
  return isRecord(servers) ? servers[serverName] : undefined
}

function authorizationOf(entry: Record<string, unknown>): string {
  const headers = isRecord(entry.headers) ? entry.headers : null
  if (!headers) return ''
  if (typeof headers.Authorization === 'string') return headers.Authorization
  const key = Object.keys(headers).find(name => name.toLowerCase() === 'authorization')
  return key && typeof headers[key] === 'string' ? headers[key] : ''
}

function pairingOf(entry: Record<string, unknown>, token: string): CodexPairingStatus {
  const authorization = authorizationOf(entry)
  if (!token) return authorization ? 'stored' : 'unpaired'
  return authorization === `Bearer ${token}` ? 'paired' : 'outdated'
}

export async function inspectAntigravityAgent(token: string): Promise<AgentInstallStatus> {
  const path = configPath()
  const locations = [{ label: '配置文件', path }]
  const result = await readConfig(path)
  if (result.kind === 'invalid') return { installation: 'unknown', detail: '无法读取 Antigravity 配置。', locations, removable: false }
  const entry = result.kind === 'ok' ? entryOf(result.value) : undefined
  if (isAntigravityCampusConnector(entry)) {
    return { installation: 'installed', pairing: pairingOf(entry, token), locations, removable: true }
  }
  if (entry !== undefined) return { installation: 'partial', detail: '已有同名连接器与校园配置冲突。', locations, removable: false }
  return { installation: 'not-installed', locations, removable: false }
}

export async function installAntigravity(token: string, url = endpoint): Promise<void> {
  if (process.platform !== 'win32') throw new Error('Antigravity 一键安装目前只支持 Windows。')
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('访问密钥格式不正确，请从「Agent 连接」重新复制。')
  const path = configPath()
  const result = await readConfig(path)
  if (result.kind === 'invalid') throw new Error('Antigravity 的 mcp_config.json 无法解析，请先手动修正该文件。')
  const existing = result.kind === 'ok' ? result.value : {}
  const servers = isRecord(existing.mcpServers) ? existing.mcpServers : {}
  const current = entryOf(existing)
  if (current !== undefined && !isAntigravityCampusConnector(current)) {
    throw new Error('Antigravity 中已有同名连接器与校园配置冲突。')
  }
  const nextEntry = antigravityConfigEntry(token, url)
  if (isDeepStrictEqual(current, nextEntry)) return
  if (result.kind === 'ok' && result.original.trim() && !(serverName in servers)) {
    try { await copyFile(path, `${path}.bak-before-xjtlu`) } catch { /* 备份失败不阻断接入 */ }
  }
  const next = { ...existing, mcpServers: { ...servers, [serverName]: nextEntry } }
  await writeAgentConfig(path, result.kind === 'ok' ? result.original : undefined, `${JSON.stringify(next, null, 2)}\n`)
}

export async function uninstallAntigravity(): Promise<boolean> {
  const path = configPath()
  const result = await readConfig(path)
  if (result.kind === 'invalid') throw new Error('Antigravity 的 mcp_config.json 无法解析。')
  if (result.kind !== 'ok') return false
  const entry = entryOf(result.value)
  if (!isAntigravityCampusConnector(entry)) return false
  const servers = { ...(result.value.mcpServers as Record<string, unknown>) }
  delete servers[serverName]
  const next = { ...result.value, mcpServers: servers }
  await writeAgentConfig(path, result.original, `${JSON.stringify(next, null, 2)}\n`)
  return true
}
