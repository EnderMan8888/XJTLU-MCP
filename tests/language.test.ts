import { it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { academicLabel, gradeHeading } from '../src/shared/i18n/academic.ts'
import { bookingStatus, locale, msg, redactedText, setLanguage, t } from '../src/shared/i18n/index.ts'
import { interfaceText } from '../src/shared/i18n/interfaceText.ts'
import { serviceText } from '../src/shared/i18n/serviceText.ts'
import { toolText } from '../src/shared/i18n/toolText.ts'
import { MCP_TOOLS } from '../src/shared/mcp.ts'
import { codexPluginLink, refreshCodexLanguage } from '../src/main/codex-plugin.ts'
import { initialEbridgeState } from '../src/shared/ebridge.ts'
import { schoolLoginFailure } from '../src/main/school-login-window.ts'

const chinese = /[\p{Script=Han}。；：（）]/u

it('uses English throughout the app catalogue, MCP summaries, dynamic statuses and cached messages', tctx => {
  tctx.after(() => setLanguage('zh-CN'))
  const snapshot = initialEbridgeState()
  assert.equal(t('今日考试'), '今日考试')
  assert.equal(locale(), 'zh-CN')
  setLanguage('en')
  assert.equal(locale(), 'en-GB')
  assert.equal(t('今日考试'), 'Today’s exams')
  for (const catalogue of [interfaceText, serviceText, toolText]) {
    for (const [key,value] of Object.entries(catalogue)) assert.doesNotMatch(value, chinese, key)
  }
  const examples = [
    ...Object.values(MCP_TOOLS), snapshot.message,
    schoolLoginFailure('学校登录已过期，请重新连接后再操作。',false),
    '邮箱域名解析失败（-105）。', 'Outlook 返回了邮箱错误页（HTTP 503）。',
    '学校已暂停座位预约。学校显示的日期为 2027-02-10 至 2027-02-16。',
    '已开启，可向本机 Agent 提供 23 项校园工具。',
    '单节考勤目前仅支持北京时间今天、昨天、明天：2026-12-27、2026-12-28、2026-12-29。',
    '以下课程的单节考勤未更新：ABC101、DEF201。 单节考勤仍在读取。',
    '学校已确认预约成功：DEMO01，2027-01-02 15:00–17:00。',
    '学校当前不允许这条预约暂离，请刷新预约记录。', '园区 3F',
    '1 门课的分项成绩尚无法确认学期，可在所有成绩中查看。',
    '安装完成。请重新打开 腾讯 WorkBuddy。'
  ]
  for (const value of examples) assert.doesNotMatch(msg(value), chinese, value)
  assert.equal(academicLabel('第一学期'),'Semester 1')
  assert.equal(redactedText('学校通知 [学校链接]'),'学校通知 [university link]')
  assert.equal(gradeHeading({key:'contributiontocoursetotal',label:'对课程总成绩的贡献'}),'Contribution to course total')
  assert.equal(bookingStatus('已签到、暂离'),'Checked in, On a break')
  setLanguage('zh-CN')
  assert.equal(msg(snapshot.message),snapshot.message)
  assert.equal(bookingStatus('已签到、暂离'),'已签到、暂离')
})

it('previews a localised Codex plugin and restores its Chinese copy without touching MCP configuration', async context => {
  const catalog = await mkdtemp(join(tmpdir(),'xjtlu-catalog-'))
  context.after(async () => { setLanguage('zh-CN'); await rm(catalog,{recursive:true,force:true}) })
  setLanguage('en')
  const preview = new URL(await codexPluginLink(catalog, process.cwd()))
  assert.equal(preview.protocol,'codex:')
  const dir = join(catalog,'plugins','xjtlu-campus')
  const manifest = () => readFile(join(dir,'.codex-plugin','plugin.json'),'utf8')
  const config = await readFile(join(dir,'.mcp.json'),'utf8')
  assert.doesNotMatch(await manifest(),chinese)
  setLanguage('zh-CN')
  await refreshCodexLanguage(catalog,process.cwd())
  assert.match(await manifest(),chinese)
  assert.equal(await readFile(join(dir,'.mcp.json'),'utf8'),config)
})
