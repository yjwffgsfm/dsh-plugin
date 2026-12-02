/**
 * 构建期风险（lib/harness.js）的回归测试。
 *
 * 这里钉死的是「哪些算错、哪些不算错」。第二轮踩过的两次误报必须留痕：
 *  - 把字面量 `>` 当硬错误 → 本仓库上游自己就写着 `Machines > Add device`，误报；
 *  - 把值首的裸空格当硬错误 → 上游 bug_report_instructions_suffix 就是那个形态，又误报。
 *
 * 运行：node test/harness.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { tmpdir } from 'node:os'

const { scanRawForBuildHazards, scanValueForBuildHazards, checkWellFormed } = await import('../lib/harness.js')
const { planEdits } = await import('../lib/apply.js')

let failures = 0
const lines = []
/**
 * @param {string} name
 * @param {() => (void|Promise<void>)} fn
 */
async function test(name, fn) {
  try { await fn(); lines.push('PASS ' + name) }
  catch (error) { failures += 1; lines.push('FAIL ' + name + ' :: ' + (error && error.message)) }
}

const codes = raw => scanRawForBuildHazards(raw).map(hit => hit.code)
const sev = raw => Object.fromEntries(scanRawForBuildHazards(raw).map(hit => [hit.code, hit.severity]))

await test('字面量 < 是 error', async () => {
  const hits = scanRawForBuildHazards('a < b')
  assert.equal(hits.find(hit => hit.code === 'raw-lt')?.severity, 'error')
})

await test('字面量 > 只是 warn，不是 error（上游自己就这么写）', async () => {
  assert.equal(sev('Machines > Add device')['raw-gt'], 'warn')
})

await test('&lt; / &gt; 实体不报', async () => {
  assert.deepEqual(codes('a &lt; b &gt; c'), [])
})

await test('&#160; 不报', async () => {
  assert.deepEqual(codes('如需报告问题，请&#160;'), [])
})

await test('裸单引号是 error，转义后不报', async () => {
  const quote = String.fromCharCode(39)
  assert.ok(codes('复' + quote + '制').includes('apostrophe'))
  // 反斜杠转义：\\' 写法下 aapt 不报
  assert.deepEqual(codes('复\\' + quote + '制'), [])
})

await test('未转义 & 是 error，&amp; 不报', async () => {
  assert.ok(codes('a & b').includes('ampersand'))
  assert.deepEqual(codes('a &amp; b'), [])
})

await test('裸前导空格只是 warn（与上游同形态）', async () => {
  assert.equal(sev(' and include the identifier below.')['leading-space'], 'warn')
})

await test('引号包裹或 \\u0020 保白时不报首尾空格', async () => {
  assert.deepEqual(codes('" leading"'), [])
  assert.deepEqual(codes('\\u0020leading'), [])
})

await test('换行 + 缩进是源码排版，不报', async () => {
  // XML 解析器本来就会把属性外的换行变空格，这不是「被折叠掉的前导空格」
  assert.deepEqual(codes('\n    foo'), [])
})

await test('写盘闸门只拦 error 级（< 与裸引号），> 放行', async () => {
  assert.equal(scanValueForBuildHazards('a < b').length, 1)
  const quote = String.fromCharCode(39)
  assert.equal(scanValueForBuildHazards('a' + quote + 'b').length, 1)
  assert.equal(scanValueForBuildHazards('Machines > Add device').length, 0)
})

await test('良构性检查：正常资源文件通过', async () => {
  assert.equal(checkWellFormed('<?xml version="1.0"?>\n<resources>\n  <string name="a">x</string>\n</resources>').ok, true)
})

await test('良构性检查：未闭合标签能抓到', async () => {
  assert.equal(checkWellFormed('<resources><string name="a">x</resources>').ok, false)
})

await test('planEdits 拒绝含字面量 < 的译文', async () => {
  const work = await mkdtemp(path.join(tmpdir(), 'tszh-hz-'))
  const res = path.join(work, 'android', 'src', 'main', 'res')
  await mkdir(path.join(res, 'values-zh-rCN'), { recursive: true })
  await writeFile(path.join(res, 'values-zh-rCN', 'strings.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n</resources>\n', 'utf8')
  const planned = planEdits(work, [{ name: 'x', value: '点按 < 继续' }], { createIfMissing: true })
  assert.equal(planned.status, 'error')
  assert.ok(planned.message.includes('构建失败'))
  // allowHazards 能放行写盘行为；但落盘后的文件仍要经过良构性检查，
  // 字面量 < 会让 XML 直接坏掉，所以最终仍被拒绝——这是期望行为。
  const forced = planEdits(work, [{ name: 'x', value: '点按 < 继续' }], { createIfMissing: true, allowHazards: true })
  assert.equal(forced.status, 'error')
  assert.ok(forced.message.includes('良构'))
  await rm(work, { recursive: true, force: true })
})

await test('planEdits 拒绝把文件写成非良构 XML', async () => {
  const work = await mkdtemp(path.join(tmpdir(), 'tszh-hz-'))
  const res = path.join(work, 'android', 'src', 'main', 'res')
  await mkdir(path.join(res, 'values-zh-rCN'), { recursive: true })
  // 有 </resources> 所以能改写，但里面残留未闭合的 <string>：
  // 只靠 upsert 看不出来，必须由落盘前的良构性检查兜住。
  await writeFile(
    path.join(res, 'values-zh-rCN', 'strings.xml'),
    '<?xml version="1.0"?>\n<resources>\n  <string name="a">x\n</resources>\n',
    'utf8',
  )
  const planned = planEdits(work, [{ name: 'b', value: 'y' }], { createIfMissing: true })
  assert.equal(planned.status, 'error')
  assert.ok(planned.message.includes('良构'))
  await rm(work, { recursive: true, force: true })
})

await test('pruneBackups 只保留最近 N 份（备份在 .zh-cn-backup/）', async () => {
  const { pruneBackups, writeWithBackup } = await import('../lib/apply.js')
  const work = await mkdtemp(path.join(tmpdir(), 'tszh-bk-'))
  const res = path.join(work, 'android', 'src', 'main', 'res', 'values-zh-rCN')
  await mkdir(res, { recursive: true })
  const target = path.join(res, 'strings.xml')
  await writeFile(target, 'x', 'utf8')
  // 真实路径下才走 backupDirFor 的仓库根推导；用 writeWithBackup 生成 5 份
  for (let i = 0; i < 5; i += 1) {
    await writeFile(target, 'old' + i, 'utf8')
    writeWithBackup(target, 'new' + i)
  }
  const dir = path.join(work, '.zh-cn-backup')
  assert.ok(existsSync(dir), '备份应落在仓库根的 .zh-cn-backup/，实际没有这个目录')
  const result = pruneBackups(target, 2)
  assert.equal(result.kept, 2)
  // 5 份留 2 份 → 删 3 份
  assert.equal(result.removed.length, 3)
  // 资源目录里绝不能出现备份：这些文件会让 AAPT2 报 The file name must end with .xml
  const stray = (await readdir(res)).filter(name => name.includes('.bak-'))
  assert.equal(stray.length, 0, '资源目录里留下了备份：' + stray.join(', '))
  await rm(work, { recursive: true, force: true })
})

await test('res/ 里的遗留备份被无条件清掉（构建硬伤回归）', async () => {
  const { pruneBackups } = await import('../lib/apply.js')
  const work = await mkdtemp(path.join(tmpdir(), 'tszh-stray-'))
  const res = path.join(work, 'android', 'src', 'main', 'res', 'values-zh-rCN')
  await mkdir(res, { recursive: true })
  const target = path.join(res, 'strings.xml')
  await writeFile(target, 'x', 'utf8')
  // 复现线上事故：历史版本把 string.bak-<时间> 写在资源目录里
  for (let i = 1; i <= 2; i += 1) {
    await writeFile(target + '.bak-2026-11-26T10-43-0' + i + '-537Z', 'legacy' + i, 'utf8')
  }
  const result = pruneBackups(target, 3)
  assert.equal(result.strayRemoved.length, 2, '应清掉 2 个遗留备份')
  const left = (await readdir(res)).filter(name => name.includes('.bak-'))
  assert.equal(left.length, 0, '资源目录里仍留有备份：' + left.join(', '))
  await rm(work, { recursive: true, force: true })
})

console.log(lines.join(String.fromCharCode(10)))
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILED')
if (failures > 0) process.exitCode = 1
