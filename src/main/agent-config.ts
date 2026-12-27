import { randomUUID } from 'node:crypto'
import { constants, copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { MCP_PORT } from '../mcp/server.ts'
import type { CodexPairingStatus } from '../shared/mcp.ts'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function connectorDisabled(entry: unknown): boolean {
  return isRecord(entry) && (entry.enabled === false || entry.disabled === true)
}

export function authorizationOf(entry: unknown): string | undefined {
  if (!isRecord(entry) || !isRecord(entry.headers)) return
  const keys = Object.keys(entry.headers).filter(name => name.toLowerCase() === 'authorization')
  // Duplicate headers can be resolved differently by different HTTP clients.
  const value = keys.length === 1 ? entry.headers[keys[0]] : undefined
  return typeof value === 'string' ? value : undefined
}

export function headerPairing(entry: unknown, token: string): CodexPairingStatus {
  const authorization = authorizationOf(entry)
  if (!authorization || !/^Bearer [a-f0-9]{64}$/.test(authorization)) return 'unpaired'
  if (!token) return 'stored'
  return authorization === `Bearer ${token}` ? 'paired' : 'outdated'
}

function campusUrl(url: unknown): boolean {
  return url === `http://127.0.0.1:${MCP_PORT}/mcp` || url === `http://localhost:${MCP_PORT}/mcp`
}

// A matching name alone is not ownership. Never edit an ambiguous mixed entry.
export function isCampusConnector(value: unknown, allowLegacyServerUrl = false): value is Record<string, unknown> {
  if (!isRecord(value) || 'command' in value) return false
  if ('serverUrl' in value && !campusUrl(value.serverUrl)) return false
  return 'url' in value ? campusUrl(value.url) : allowLegacyServerUrl && campusUrl(value.serverUrl)
}

export async function backupAgentConfig(path: string): Promise<void> {
  try { await copyFile(path, `${path}.bak-before-xjtlu`, constants.COPYFILE_EXCL) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error('无法备份客户端配置，已取消安装。')
  }
}

export async function readAgentConfig(path: string): Promise<string | undefined> {
  try { return await readFile(path, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

export async function writeAgentConfig(path: string, original: string | undefined, contents: string): Promise<void> {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true })
  const temporary = join(directory, `.xjtlu-mcp-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 })
    if (await readAgentConfig(path) !== original) throw new Error('客户端配置刚刚发生了变化，请重试。')
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}
