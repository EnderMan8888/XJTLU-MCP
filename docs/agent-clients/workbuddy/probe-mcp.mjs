// WorkBuddy 接入的本机只读探针。
//
// 用途：在写入 mcp.json 之后、点「信任」之前，先确认地址与访问密钥本身可用；
// 也可在统一验收时复核工作台当前工具的发现与 get_connection_status。
//
// 只做三次只读请求（initialize / tools/list / get_connection_status）与两次
// 负例（错误密钥、无密钥）。不调用任何学校数据工具，不发起预约、不下载文件，
// 不输出访问密钥、学校账号或签名链接，只输出脱敏的状态与数量。
//
// 用法（访问密钥来自启动进程的环境变量，不写进命令行）：
//   PowerShell:  $env:XJTLU_MCP_TOKEN = '<从「Agent 连接」页复制的访问密钥>'
//                node --experimental-strip-types docs/agent-clients/workbuddy/probe-mcp.mjs
//   指定其他地址: node --experimental-strip-types docs/agent-clients/workbuddy/probe-mcp.mjs http://127.0.0.1:39527/mcp
//
// 退出码：0 全部通过；1 有失败项。

import { MCP_TOOLS } from '../../../src/shared/mcp.ts'
import pkg from '../../../package.json' with { type: 'json' }

const url = process.argv[2] || 'http://127.0.0.1:39527/mcp'
const token = process.env.XJTLU_MCP_TOKEN || ''
const results = []
const WANTED = Object.keys(MCP_TOOLS)

function record(name, pass, detail) {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${detail}`)
}

async function rpc(payload, { bearer, sessionId } = {}) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
  if (bearer) headers.authorization = `Bearer ${bearer}`
  if (sessionId) headers['mcp-session-id'] = sessionId
  const res = await fetch(url, { method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(10_000), body: JSON.stringify(payload) })
  const text = await res.text()
  const type = res.headers.get('content-type') || ''
  let json = null
  if (type.includes('text/event-stream')) {
    const line = text.split('\n').find((l) => l.startsWith('data:'))
    if (line) { try { json = JSON.parse(line.slice(5).trim()) } catch {} }
  } else {
    try { json = JSON.parse(text) } catch {}
  }
  return { status: res.status, sessionId: res.headers.get('mcp-session-id'), json, text }
}

const init = (id, bearer) => rpc({
  jsonrpc: '2.0', id, method: 'initialize',
  params: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'workbuddy-pairing-probe', version: pkg.version } }
}, { bearer })

// 只保留可用于验收的字段：ok/code/stale/complete 与各来源的 phase、connected、needsLogin。
function redact(payload) {
  if (!payload || typeof payload !== 'object') return null
  const out = { ok: payload.ok, code: payload.code ?? null, stale: payload.stale, complete: payload.complete, sources: {} }
  for (const [name, value] of Object.entries(payload.data || {})) {
    if (['ams', 'ebridge', 'library', 'lmc', 'mail'].includes(name) && value && typeof value === 'object') {
      out.sources[name] = { phase: value.phase ?? null, connected: value.connected ?? null, needsLogin: value.needsLogin ?? null }
    }
  }
  return out
}

async function main() {
  const endpoint = URL.parse(url)
  if (!endpoint || !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/mcp$/.test(url)) {
    record('服务地址', false, '仅支持本机 HTTP MCP 服务。')
    return
  }
  if (!/^[a-f0-9]{64}$/.test(token)) {
    record('访问密钥', false, '未设置有效的 XJTLU_MCP_TOKEN，未发起请求')
    return
  }
  const first = await init(1, token)
  record('initialize', first.status === 200 && Boolean(first.json?.result), `HTTP ${first.status}, server=${first.json?.result?.serverInfo?.name ?? 'n/a'} ${first.json?.result?.serverInfo?.version ?? ''}`)
  if (first.status !== 200 || first.json?.result?.serverInfo?.name !== 'xjtlu-campus') {
    record('校园服务', false, '未收到工作台的握手响应')
    return
  }
  const sessionId = first.sessionId

  await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, { bearer: token, sessionId })

  const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { bearer: token, sessionId })
  const names = (list.json?.result?.tools || []).map((t) => t.name)
  const missing = WANTED.filter((n) => !names.includes(n))
  record('tools/list', names.length === WANTED.length && missing.length === 0, `发现 ${names.length} 项${missing.length ? `，缺少 ${missing.join(',')}` : ''}`)

  const call = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_connection_status', arguments: {} } }, { bearer: token, sessionId })
  let payload = call.json?.result?.structuredContent
  if (!payload) { try { payload = JSON.parse(call.json?.result?.content?.[0]?.text ?? 'null') } catch {} }
  const summary = redact(payload)
  record('get_connection_status', call.status === 200 && call.json?.result?.isError !== true && summary?.ok === true, `HTTP ${call.status}, isError=${call.json?.result?.isError ?? 'n/a'}`)
  if (summary) console.log(`      ${JSON.stringify(summary.sources)}`)

  const version = payload?.data?.integrations?.workbuddy?.version
  record('WorkBuddy 接入版本', version === pkg.version && version === payload?.data?.serverVersion && version === first.json.result.serverInfo.version, 'v' + (version || '?'))

  const wrong = await init(4, (token[0] === 'a' ? 'b' : 'a') + token.slice(1))
  record('错误密钥被拒绝', wrong.status === 401, 'HTTP ' + wrong.status)
  const anon = await init(5)
  record('无密钥被拒绝', anon.status === 401, 'HTTP ' + anon.status)

  const again = await init(6, token)
  record('换回正确密钥可恢复', again.status === 200, `HTTP ${again.status}`)
}

main()
  .catch(() => record('探针执行', false, '请核对本机服务和连接设置。'))
  .finally(() => {
    const failed = results.filter((r) => !r.pass)
    console.log(`\n${results.length - failed.length}/${results.length} 通过${failed.length ? `，失败：${failed.map((f) => f.name).join('、')}` : ''}`)
    process.exitCode = failed.length ? 1 : 0
  })
