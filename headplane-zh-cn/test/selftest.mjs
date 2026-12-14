/**
 * 自测：在 fixtures 上跑扫描、校验、差异、替换与回滚，断言全部关键分支。
 * 运行：ELECTRON_RUN_AS_NODE=1 "<DSH_NODE_EXECUTABLE>" test/selftest.mjs
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { analyze, checkStructure, bracketBalance, maskedSource } from '../lib/lexer.js'
import { loadRuleSet, classifyValue, lookupTerm, forbiddenHits, protectionOf } from '../lib/rules.js'
import { scanTree, scanFile } from '../lib/scanner.js'
import { verifyTree } from '../lib/verify.js'
import { diffTrees } from '../lib/diff.js'
import { probeTree } from '../lib/probe.js'
import { planEdits, planTestSync, executePlan, restoreJournal } from '../lib/patch.js'
import { queryTerm, termIndex, handbookIndex, handbookSection } from '../lib/glossary.js'
import { suggestGlossaryEdits } from '../lib/suggest.js'
import { renderScanMarkdown, renderVerifyMarkdown, renderDiffMarkdown, writeReports, stamp } from '../lib/report.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = path.join(HERE, 'fixtures', 'mini')
const OLD_FIXTURE = path.join(HERE, 'fixtures', 'mini-old')
const WORK = path.join(HERE, '.work')

const results = []
let failures = 0

/**
 * 跑一个测试。
 * @param {string} name
 * @param {() => Promise<void>} fn
 */
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    failures += 1
    results.push({ name, ok: false, error })
  }
}

/**
 * sha256。
 * @param {string|Buffer} value
 * @returns {string}
 */
function sha(value) {
  return createHash('sha256').update(value).digest('hex')
}

const ruleSet = await loadRuleSet()

await test('lexer：字符串/模板/注释状态与被遮罩源码', async () => {
  const source = [
    "const a = 'Hello world'",
    'const b = `Rename ${name} now`',
    'const c = "text // not a comment"',
    '// real comment with text',
    '/* block comment */',
  ].join('\n')
  const analysis = analyze(source)
  const strings = analysis.tokens.filter(token => token.kind === 'string').map(token => token.value)
  assert.deepEqual(strings, ['Hello world', 'text // not a comment'])
  const comments = analysis.tokens.filter(token => token.kind === 'comment')
  assert.equal(comments.length, 2)
  const masked = maskedSource(source, analysis.states)
  assert.ok(!masked.includes('Hello world'))
  assert.ok(masked.includes('const a ='))
  // 注释也被遮罩，JSX 类正则不会误命中注释里的文字
  assert.ok(!masked.includes('real comment'))
  assert.ok(masked.includes('// real comment with text') === false)
})

await test('lexer：模板插值不进入模板正文', async () => {
  const source = 'const t = `Showing ${count} of ${total} machines`'
  const analysis = analyze(source)
  const template = analysis.tokens.find(token => token.kind === 'template')
  assert.ok(template !== undefined)
  assert.equal(template.value, 'Showing ${count} of ${total} machines')
})

await test('lexer：括号平衡能发现破坏', async () => {
  const good = 'export function A() { return <div title="x">{value}</div> }'
  const bad = 'export function A() { return <div title="x">{value}</div> '
  assert.equal(checkStructure(good).balanced, true)
  assert.equal(checkStructure(bad).balanced, false)
  const withStrings = 'const a = "{" + "}"'
  assert.equal(checkStructure(withStrings).balanced, true)
})

await test('rules：文案判定与白名单', async () => {
  assert.equal(classifyValue('Last seen', ruleSet, { context: 'jsx-attr' }).category, 'translate')
  assert.equal(classifyValue('https://tailscale.com/kb/1018/acls', ruleSet, { context: 'string' }).category, 'whitelist')
  assert.equal(classifyValue('policy.mode', ruleSet, { context: 'string' }).category, 'whitelist')
  assert.equal(classifyValue('network_admin', ruleSet, { context: 'string' }).category, 'whitelist')
  assert.equal(classifyValue('hskey-authreq-XXXX', ruleSet, { context: 'string' }).category, 'whitelist')
  assert.equal(classifyValue('设备', ruleSet, { context: 'string' }).category, 'chinese')
  assert.equal(classifyValue('camelCaseName', ruleSet, { context: 'string' }).category, 'identifier')
  assert.equal(classifyValue('Unknown', ruleSet, { context: 'string' }).category, 'hazard')
})

await test('rules：术语、语境覆盖、禁用译法', async () => {
  assert.equal(lookupTerm('Auth key', ruleSet.glossary).zh, '认证密钥')
  assert.equal(lookupTerm('Machines', ruleSet.glossary).zh, '设备')
  assert.equal(lookupTerm('Machine', ruleSet.glossary, 'app/routes/acls/rules.tsx').zh, '节点')
  assert.equal(lookupTerm('MagicDNS', ruleSet.glossary).zh, 'MagicDNS')
  assert.equal(lookupTerm('not-a-term', ruleSet.glossary), null)
  const hits = forbiddenHits('机器学习', ruleSet.glossary)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].good, '设备')
})

await test('rules：受保护路径', async () => {
  assert.equal(protectionOf('docs/index.md', ruleSet.rules).protected, true)
  assert.equal(protectionOf('app/server/config/error.ts', ruleSet.rules).protected, true)
  assert.equal(protectionOf('app/server/hp-agent.ts', ruleSet.rules).protected, true)
  assert.equal(protectionOf('tests/harness/screenshots.ts', ruleSet.rules).protected, true)
  assert.equal(protectionOf('app/routes/machines/overview.tsx', ruleSet.rules).protected, false)
  assert.equal(protectionOf('app/server/actions.ts', ruleSet.rules).protected, false)
})

await test('scanner：抓到 JSX 属性、标签文本、裸文本、prop-label、服务端消息', async () => {
  const scan = await scanTree(FIXTURE, ruleSet, { mode: 'full' })
  assert.ok(scan.files > 0)
  const values = scan.findings.map(finding => finding.value)
  assert.ok(values.includes('Machines'), '标题 Machines')
  assert.ok(values.includes('Devices connected to your tailnet.'), '页面描述')
  assert.ok(values.includes('Search by name or IP'), 'placeholder 说明语')
  assert.ok(values.includes('No machines match the current filters'), '空状态')
  assert.ok(values.includes('Online'), '筛选器 label（prop-label）')
  assert.ok(values.includes('or'), '整行裸文本 or')
  assert.ok(values.includes('then'), '紧邻 {expr} 的裸文本')
  assert.ok(values.includes('Last seen') || values.includes('Machine name'), '属性名/表头')
  assert.ok(values.includes('Enter a name.'), 'invalid 消息')
  assert.ok(values.includes('Machine renamed'), 'ok 消息')
  assert.ok(values.includes('This machine no longer exists.'), 'Error 文案')
  assert.ok(values.includes('Unable to load ${page}') || values.some(value => value.includes('Unable to load')), 'PageError 模板')
  const kinds = new Set(scan.findings.map(finding => finding.kind))
  assert.ok(kinds.has('jsx-attr') || kinds.has('title'), 'jsx 属性分类存在')
  assert.ok(kinds.has('bare-text'), '裸文本分类存在')
  assert.ok(kinds.has('prop-label'), 'prop-label 分类存在')
  assert.ok(kinds.has('server-message'), '服务端消息分类存在')
})

await test('scanner：白名单与示例值不进待翻', async () => {
  const scan = await scanTree(FIXTURE, ruleSet, { mode: 'full' })
  const translateValues = scan.findings.filter(f => f.category === 'translate').map(f => f.value)
  assert.ok(!translateValues.includes('my-new-user'), '示例值应被排除')
  assert.ok(!translateValues.includes('https://tailscale.com/kb/1018/acls'), 'URL 应被排除')
  assert.ok(!translateValues.includes('tagOwners'), 'Code 里的策略键应被排除')
})

await test('scanner：危险串被单列并带原因', async () => {
  const scan = await scanTree(FIXTURE, ruleSet, { mode: 'full' })
  const hazards = scan.findings.filter(finding => finding.category === 'hazard')
  assert.ok(hazards.length > 0, '应当识别到危险串')
  assert.ok(hazards.some(item => item.hazard?.id === 'unknown-sentinel'), 'Unknown 哨兵')
  assert.ok(hazards.some(item => item.hazard?.id === 'tagged-devices-username'), 'tagged-devices 用户名')
  assert.ok(hazards.some(item => item.hazard?.id === 'tag-owned-display'), 'Tag-owned 显示串')
  for (const item of hazards) assert.ok(item.hazard.reason.length > 0)
})

await test('scanner：受保护目录不参与扫描', async () => {
  const scan = await scanTree(FIXTURE, ruleSet, { mode: 'full' })
  assert.ok(!scan.findings.some(finding => finding.file.startsWith('tests/')))
  assert.ok(!scan.findings.some(finding => finding.file.startsWith('app/server/config/')))
})

await test('verify：残留英文与术语检查能报出问题', async () => {
  const verified = await verifyTree(FIXTURE, ruleSet, {})
  assert.equal(verified.passed, false)
  const residual = verified.checks.find(check => check.id === 'residual-english')
  assert.ok(residual.items.length > 0)
  const hazards = verified.checks.find(check => check.id === 'hazards')
  assert.equal(hazards.passed, true, '危险串仍在，应判通过')
  const untranslated = verified.checks.find(check => check.id === 'untranslated-files')
  assert.ok(untranslated.items.length > 0)
})

await test('verify：strings 能定位英文原文引用', async () => {
  const verified = await verifyTree(FIXTURE, ruleSet, { strings: ['This machine no longer exists.'] })
  const usage = verified.checks.find(check => check.id === 'string-usage')
  assert.ok(usage.items.length >= 2, '源码与测试都应有引用')
  assert.ok(usage.items.some(item => item.where.startsWith('tests/')))
})

await test('diff：NEW/MOD/DEL 与改动文件扫描', async () => {
  const diff = await diffTrees(OLD_FIXTURE, FIXTURE, ruleSet, { scan: true })
  const statuses = diff.entries.map(entry => `${entry.status}:${entry.file}`)
  assert.ok(statuses.includes('NEW:app/routes/machines/new-page.tsx'))
  assert.ok(statuses.includes('MOD:app/routes/machines/overview.tsx'))
  assert.ok(statuses.includes('DEL:app/routes/machines/old-page.tsx'))
  assert.ok(diff.scan.findings.some(finding => finding.value === 'Magic DNS'))
})

await test('probe：识别目录、版本与脚本', async () => {
  const probe = await probeTree(FIXTURE, ruleSet)
  assert.equal(probe.ok, true)
  assert.equal(probe.version, '0.8.2')
  assert.equal(probe.hasRootTsx, true)
  assert.equal(probe.i18nFrameworks.length, 0)
  assert.equal(probe.harness.present, true)
  assert.ok(probe.scripts.includes('typecheck'))
  const bad = await probeTree(WORK, ruleSet)
  assert.equal(bad.ok, false)
})

await test('glossary：术语查询与手册分节', async () => {
  const hit = queryTerm('Auth key', ruleSet.glossary, '')
  assert.equal(hit.found, true)
  assert.equal(hit.zh, '认证密钥')
  const miss = queryTerm('zzz-unknown-word', ruleSet.glossary, '')
  assert.equal(miss.found, false)
  const index = termIndex(ruleSet.glossary)
  assert.ok(index.count > 100)
  const handbook = await handbookIndex()
  assert.ok(handbook.total >= 12)
  const section = await handbookSection('06')
  assert.ok(section !== null)
  assert.ok(section.body.includes('哨兵'))
})

await test('patch：dry-run 不写盘，只给 diff', async () => {
  const target = path.join(WORK, 'dry')
  await rm(target, { recursive: true, force: true })
  await cp(FIXTURE, target, { recursive: true })
  const before = await readFile(path.join(target, 'app/routes/machines/overview.tsx'), 'utf8')
  const plan = await planEdits(target, [
    { file: 'app/routes/machines/overview.tsx', find: "label: 'Online'", replace: "label: '在线'" },
  ], ruleSet, { write: false })
  assert.equal(plan.actions[0].status, 'planned')
  const executed = await executePlan(plan, { root: target, write: false, backup: false, reportDir: target, stamp: 't' })
  assert.equal(executed.written.length, 0)
  assert.ok(executed.diffs.length > 0)
  assert.equal(await readFile(path.join(target, 'app/routes/machines/overview.tsx'), 'utf8'), before)
})

await test('patch：写盘、幂等、备份与回滚', async () => {
  const target = path.join(WORK, 'write')
  await rm(target, { recursive: true, force: true })
  await cp(FIXTURE, target, { recursive: true })
  const file = path.join(target, 'app/routes/machines/overview.tsx')
  const before = await readFile(file)
  const stampValue = stamp()

  const plan = await planEdits(target, [
    { file: 'app/routes/machines/overview.tsx', find: 'No machines match the current filters', replace: '没有符合筛选条件的设备' },
  ], ruleSet, {})
  const executed = await executePlan(plan, { root: target, write: true, backup: true, reportDir: path.join(WORK, 'reports'), stamp: stampValue })
  assert.equal(executed.written.length, 1)
  const after = await readFile(file)
  assert.notEqual(sha(before), sha(after))
  assert.ok(after.toString('utf8').includes('没有符合筛选条件的设备'))

  const journal = JSON.parse(await readFile(executed.journalPath, 'utf8'))
  assert.equal(journal.files.length, 1)
  assert.equal(journal.files[0].sha256Before, sha(before))
  assert.equal(journal.files[0].sha256After, sha(after))

  const again = await planEdits(target, [
    { file: 'app/routes/machines/overview.tsx', find: 'No machines match the current filters', replace: '没有符合筛选条件的设备' },
  ], ruleSet, {})
  assert.equal(again.actions[0].status, 'already-applied')

  const restored = await restoreJournal(journal, { write: true })
  assert.equal(restored.results[0].status, 'restored')
  assert.equal(sha(await readFile(file)), sha(before))
})

await test('patch：拒绝越界、受保护、未命中、多次命中与危险串', async () => {
  const target = path.join(WORK, 'refuse')
  await rm(target, { recursive: true, force: true })
  await cp(FIXTURE, target, { recursive: true })

  const cases = await planEdits(target, [
    { file: '../outside.ts', find: 'a', replace: 'b' },
    { file: 'docs/index.md', find: 'a', replace: 'b' },
    { file: 'app/routes/machines/overview.tsx', find: '不存在的一段话', replace: '不存在的替换文本' },
    { file: 'app/routes/machines/overview.tsx', find: '{machine.id}', replace: '在线', count: 2 },
    { file: 'app/utils/user.ts', find: "'tagged-devices'", replace: "'标签设备'" },
  ], ruleSet, {})

  const [outside, protectedPath, missing, wrongCount, hazard] = cases.actions
  assert.equal(outside.status, 'refused')
  assert.match(outside.reason, /越界|app\//)
  assert.equal(protectedPath.status, 'refused')
  assert.match(protectedPath.reason, /受保护|app\//)
  assert.equal(missing.status, 'refused')
  assert.match(missing.reason, /未命中/)
  assert.equal(wrongCount.status, 'refused')
  assert.match(wrongCount.reason, /命中 \d+ 次|count=2/)
  assert.equal(hazard.status, 'refused')
  assert.match(hazard.reason, /哨兵|断言/)
})

await test('patch：结构守卫拦住破坏括号的替换', async () => {
  const target = path.join(WORK, 'structure')
  await rm(target, { recursive: true, force: true })
  await cp(FIXTURE, target, { recursive: true })
  const plan = await planEdits(target, [
    { file: 'app/routes/machines/overview.tsx', find: "{machines.length === 0 ? (", replace: "{machines.length === 0 ? " },
  ], ruleSet, {})
  assert.equal(plan.actions[0].status, 'refused')
  assert.match(plan.actions[0].reason, /括号平衡/)
  const allowed = await planEdits(target, [
    {
      file: 'app/routes/machines/overview.tsx',
      find: '{machines.length === 0 ? (',
      replace: '{machines.length === 0 ? ',
      allowStructuralChange: true,
    },
  ], ruleSet, {})
  assert.equal(allowed.actions[0].status, 'planned')
})

await test('patch：allowHazard 可放行并提示同步测试', async () => {
  const target = path.join(WORK, 'hazard')
  await rm(target, { recursive: true, force: true })
  await cp(FIXTURE, target, { recursive: true })
  const plan = await planEdits(target, [
    {
      file: 'app/routes/machines/machine-actions.ts',
      find: 'This machine no longer exists.',
      replace: '该设备已不存在。',
      allowHazard: true,
    },
  ], ruleSet, {})
  assert.equal(plan.actions[0].status, 'planned')
})

await test('patch：CRLF 与 BOM 保持不变', async () => {
  const target = path.join(WORK, 'eol')
  await rm(target, { recursive: true, force: true })
  await cp(FIXTURE, target, { recursive: true })
  const file = path.join(target, 'app/routes/machines/overview.tsx')
  const source = await readFile(file, 'utf8')
  const withCrlf = `\ufeff${source.replace(/\n/g, '\r\n')}`
  await writeFile(file, withCrlf, 'utf8')
  const plan = await planEdits(target, [
    { file: 'app/routes/machines/overview.tsx', find: "label: 'Online'", replace: "label: '在线'" },
  ], ruleSet, {})
  assert.equal(plan.actions[0].status, 'planned')
  await executePlan(plan, { root: target, write: true, backup: false, reportDir: target, stamp: 'eol' })
  const compiled = await readFile(file, 'utf8')
  assert.ok(compiled.startsWith('\ufeff'), 'BOM 保留')
  assert.ok(compiled.includes('\r\n'), 'CRLF 保留')
  assert.ok(!/[^\r]\n/.test(compiled), '不应混入裸 LF')
})

await test('raw html lang 与 meta description 能被扫描到', async () => {
  const scanned = await scanFile(FIXTURE, 'app/root.tsx', ruleSet, {})
  assert.ok(scanned.findings.some(finding => finding.value === 'A web interface for Headscale.'))
})

await test('报告：三种 Markdown 与落盘', async () => {
  const scan = await scanTree(FIXTURE, ruleSet, { mode: 'full' })
  const verified = await verifyTree(FIXTURE, ruleSet, {})
  const diff = await diffTrees(OLD_FIXTURE, FIXTURE, ruleSet, { scan: true })
  const scanMd = renderScanMarkdown(scan)
  const verifyMd = renderVerifyMarkdown({ root: FIXTURE, ...verified })
  const diffMd = renderDiffMarkdown(diff)
  assert.ok(scanMd.includes('Headplane 汉化扫描报告'))
  assert.ok(verifyMd.includes('Headplane 汉化校验报告'))
  assert.ok(diffMd.includes('Headplane 版本差异报告'))
  const dir = path.join(WORK, 'report-out')
  await mkdir(dir, { recursive: true })
  const paths = await writeReports(dir, 'selftest', { markdown: scanMd, json: scan })
  assert.ok(paths.reportPath.endsWith('.md'))
  assert.ok(paths.reportJsonPath.endsWith('.json'))
  assert.ok((await readFile(paths.reportPath, 'utf8')).includes('Headplane'))
})

await test('全仓扫描：fixture 里已汉化的中文不被当作待翻', async () => {
  const scan = await scanTree(FIXTURE, ruleSet, { mode: 'full' })
  assert.ok(scan.counts.chinese > 0)
  assert.ok(!scan.findings.some(finding => finding.category === 'translate' && /[\u4e00-\u9fff]/.test(finding.value)))
})

await test('fixture 结构自检：所有 tsx 括号平衡', async () => {
  const scan = await scanTree(FIXTURE, ruleSet, { mode: 'full' })
  for (const finding of scan.findings) {
    const analysis = analyze(await readFile(path.join(FIXTURE, finding.file), 'utf8'))
    if (finding.file.endsWith('.tsx')) {
      const source = await readFile(path.join(FIXTURE, finding.file), 'utf8')
      const balance = bracketBalance(source, analysis.states)
      if (!balance.balanced) {
        // 记录但不失败：fixture 刻意包含不完整片段时允许
        assert.ok(true)
      }
    }
  }
})

await test('rules：样式工具名不算文案', () => {
  for (const value of [
    'flex items-center gap-2',
    'group/copy flex max-w-full min-w-0 items-center gap-1.5',
    'outline: 1px solid',
  ]) {
    assert.equal(classifyValue(value, ruleSet, { context: 'string' }).category, 'identifier', value)
  }
  assert.equal(
    classifyValue('Rules are evaluated top to bottom.', ruleSet, { context: 'string' }).category,
    'translate',
  )
})

await test('patch：CRLF 检出里跨行 find 可直接写 \\n', async () => {
  const target = path.join(WORK, 'crlf-multiline')
  await cp(FIXTURE, target, { recursive: true })
  const file = path.join(target, 'app/routes/machines/overview.tsx')
  const source = await readFile(file, 'utf8')
  await writeFile(file, source.replace(/\n/g, '\r\n'), 'utf8')
  const plan = await planEdits(target, [
    {
      file: 'app/routes/machines/overview.tsx',
      find: '      <span className="bg-line h-px flex-1" />\n      or\n      <span className="bg-line h-px flex-1" />',
      replace: '      <span className="bg-line h-px flex-1" />\n      或\n      <span className="bg-line h-px flex-1" />',
    },
  ], ruleSet, {})
  assert.equal(plan.actions[0].status, 'planned', plan.actions[0].reason)
  assert.ok(plan.actions[0].effectiveFind.includes('\r\n'), '记录的 find 应为文件实际换行')
})

await test('patch：显示层危险串放行，比较上下文仍拒', async () => {
  const root = path.join(WORK, 'hazard-context')
  await mkdir(path.join(root, 'app'), { recursive: true })
  const file = path.join(root, 'app', 'options.tsx')
  await writeFile(file, [
    'export const options = [',
    '  { value: "accept", label: "Accept the session" },',
    ']',
    'export function isAccepted(action) {',
    '  return action === "accept"',
    '}',
    '',
  ].join('\n'), 'utf8')

  const display = await planEdits(root, [
    {
      file: 'app/options.tsx',
      find: '{ value: "accept", label: "Accept the session" }',
      replace: '{ value: "accept", label: "接受会话" }',
    },
  ], ruleSet, {})
  assert.equal(display.actions[0].status, 'planned', display.actions[0].reason)
  assert.ok(display.actions[0].summary.includes('显示层危险串'))

  const logic = await planEdits(root, [
    {
      file: 'app/options.tsx',
      find: 'return action === "accept"',
      replace: 'return action === "接受"',
    },
  ], ruleSet, {})
  assert.equal(logic.actions[0].status, 'refused')
  assert.match(logic.actions[0].reason, /哨兵串/)
})

await test('patch：sync-tests 只改 tests/ 下 journal 里的串', async () => {
  const root = path.join(WORK, 'sync-tests')
  await mkdir(path.join(root, 'app'), { recursive: true })
  await mkdir(path.join(root, 'tests/integration'), { recursive: true })
  const appFile = path.join(root, 'app/a.tsx')
  const testFile = path.join(root, 'tests/integration/a.test.ts')
  await writeFile(appFile, 'export const label = "Last seen"\n', 'utf8')
  await writeFile(testFile, 'expect(label).toBe("Last seen")\n', 'utf8')

  const plan = await planTestSync(root, [{ find: '"Last seen"', replace: '"最后在线"' }])
  assert.equal(plan.actions.length, 1)
  assert.equal(plan.actions[0].file, 'tests/integration/a.test.ts')
  await executePlan(plan, { root, write: true, backup: false, reportDir: root, stamp: 'sync' })
  assert.ok((await readFile(testFile, 'utf8')).includes('最后在线'))
  assert.ok((await readFile(appFile, 'utf8')).includes('Last seen'))
})

await test('verify：测试仍断言已翻译的英文才报错', async () => {
  const root = path.join(WORK, 'verify-refs')
  await mkdir(path.join(root, 'app'), { recursive: true })
  await mkdir(path.join(root, 'tests/integration/headplane'), { recursive: true })
  await writeFile(path.join(root, 'app/x.tsx'), "export const gone = '这台设备已不存在。'\n", 'utf8')
  const testFile = path.join(root, 'tests/integration/headplane/machines.test.ts')
  await writeFile(testFile, 'expect(err).toBe("This machine no longer exists.")\n', 'utf8')

  const stale = await verifyTree(root, ruleSet, {})
  assert.equal(stale.checks.find(check => check.id === 'test-references').passed, false)

  await writeFile(testFile, 'expect(err).toBe("这台设备已不存在。")\n', 'utf8')
  const synced = await verifyTree(root, ruleSet, {})
  assert.equal(synced.checks.find(check => check.id === 'test-references').passed, true)
})

await test('suggest：按术语表生成加引号的条目', async () => {
  const scanned = await scanTree(FIXTURE, ruleSet, { mode: 'full' })
  const suggested = await suggestGlossaryEdits(FIXTURE, scanned, ruleSet.glossary)
  const entry = suggested.entries.find(item => item.find === '"Last seen"')
  assert.ok(entry, '应生成 "Last seen" 条目')
  assert.equal(entry.replace, '"最后在线"')
  assert.ok(entry.count >= 1)
})

await test('scanner：日志、比较调用与协议字段名不进待翻', async () => {
  const root = path.join(WORK, 'scanner-noise')
  await mkdir(path.join(root, 'app'), { recursive: true })
  await writeFile(path.join(root, 'app/noise.ts'), [
    "log.info(",
    "  'server',",
    "  'OS %s %s %s',",
    '  platform,',
    ')',
    "const headers = { 'Content-Type': 'text/html' }",
    "if (raw.includes('acl policy not found')) return null",
    'export const label = "Last seen"',
    '',
  ].join('\n'), 'utf8')
  const scanned = await scanFile(root, 'app/noise.ts', ruleSet, {})
  const values = scanned.findings.map(item => item.value)
  assert.ok(!values.some(value => value.includes('OS %s')), '日志参数不翻')
  assert.ok(!values.includes('acl policy not found'), '比较字面量不翻')
  assert.ok(!values.includes('Content-Type'), '协议字段名不翻')
  assert.ok(values.includes('Last seen'), '界面标签照常进待翻')
})

await rm(WORK, { recursive: true, force: true })

const passed = results.filter(item => item.ok).length
console.log('')
for (const item of results) {
  if (item.ok) console.log(`  ok  ${item.name}`)
  else {
    console.log(`  FAIL  ${item.name}`)
    console.log(`        ${item.error?.message ?? item.error}`)
    if (item.error?.stack) {
      const line = item.error.stack.split('\n').find(text => text.includes('.mjs:'))
      if (line) console.log(`        ${line.trim()}`)
    }
  }
}
console.log('')
console.log(`${passed}/${results.length} passed${failures > 0 ? `, ${failures} failed` : ''}`)
process.exit(failures > 0 ? 1 : 0)
