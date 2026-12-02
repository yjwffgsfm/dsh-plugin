/**
 * tailscale_zh_cn_apply 新行为的端到端验证（跑在临时副本上，不动真实仓库）。
 * 运行：node test/apply-guard.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, copyFile, rm, readdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = process.env.TSZH_REPO ?? 'D:/项目/tailscale-android'
const RES = path.join(ROOT, 'android', 'src', 'main', 'res')

// 解析 @deepseek-ai/dsh-tools 到本地替身
const nm = new URL('../node_modules/@deepseek-ai/dsh-tools/', import.meta.url)
await mkdir(nm, { recursive: true })
await copyFile(new URL('./stubs/dsh-tools/index.js', import.meta.url), new URL('index.js', nm))
await copyFile(new URL('./stubs/dsh-tools/package.json', import.meta.url), new URL('package.json', nm))

const { defineApplyTool } = await import('../lib/tool-apply.js')
const tool = defineApplyTool()

let failures = 0
const lines = []
async function test(name, fn) {
  try { await fn(); lines.push('PASS ' + name) }
  catch (error) { failures += 1; lines.push('FAIL ' + name + ' :: ' + (error && error.message)) }
}

/** 造一个临时仓库副本。 */
async function makeRepo() {
  const work = await mkdtemp(path.join(tmpdir(), 'tszh-apply-'))
  const res = path.join(work, 'android', 'src', 'main', 'res')
  await mkdir(path.join(res, 'values'), { recursive: true })
  await mkdir(path.join(res, 'values-zh-rCN'), { recursive: true })
  await mkdir(path.join(res, 'xml'), { recursive: true })
  await copyFile(path.join(RES, 'values', 'strings.xml'), path.join(res, 'values', 'strings.xml'))
  await copyFile(path.join(RES, 'values-zh-rCN', 'strings.xml'), path.join(res, 'values-zh-rCN', 'strings.xml'))
  await copyFile(path.join(RES, 'xml', 'app_restrictions.xml'), path.join(res, 'xml', 'app_restrictions.xml'))
  return { work, zhDir: path.join(res, 'values-zh-rCN'), exec: { agent: { session: { header: { cwd: work } } } } }
}

await test('dry-run 也会拦下字面量 < 的译文', async () => {
  const { work, exec } = await makeRepo()
  const out = await tool.execute({ action: 'apply', entries: [{ name: 'learn_more', value: '点按 < 继续' }] }, exec)
  assert.equal(out.status, 'error')
  assert.ok(out.summary.includes('构建失败'))
  assert.equal(out.wrote, false)
  await rm(work, { recursive: true, force: true })
})

await test('含 > 的译文正常放行（不误拦）', async () => {
  const { work, exec } = await makeRepo()
  const out = await tool.execute({ action: 'apply', entries: [{ name: 'learn_more', value: '机器 → 添加设备' }] }, exec)
  assert.equal(out.status, 'ok')
  await rm(work, { recursive: true, force: true })
})

await test('落盘后备份只留最近 3 份，且资源目录里一份都不留', async () => {
  const { work, zhDir, exec } = await makeRepo()
  // 先塞 6 份旧备份到资源目录——这是历史版本的形态，同时也是构建失败的根因。
  // 它们会被无条件清掉（不是「按份数保留」），所以下面统计备份份数时看的是新位置。
  for (let i = 1; i <= 6; i += 1) {
    await copyFile(path.join(zhDir, 'strings.xml'), path.join(zhDir, 'strings.xml.bak-2026-02-0' + i + 'T00-00-00-000Z'))
  }
  const out = await tool.execute({ action: 'apply', entries: [{ name: 'learn_more', value: '了解更多信息' }], write: true }, exec)
  assert.equal(out.wrote, true)
  // 资源目录必须被清空：AAPT2 会扫 res/values-*/ 下的每个文件，
  // 不以 .xml 结尾就报 "The file name must end with .xml"，packageDebugResources 直接失败
  const strays = (await readdir(zhDir)).filter(name => name.includes('.bak-'))
  assert.equal(strays.length, 0, '资源目录里仍有备份（会让构建失败）：' + strays.join(', '))
  // 本次落盘只产生 1 份新备份，落在资源目录之外；3 份是上限，不是必然产出。
  // 真正要守的是「不在 res/ 里」+「不超过 keep」，而不是精确等于 keep。
  const backupDir = path.join(work, '.zh-cn-backup')
  assert.ok(existsSync(backupDir), '备份应落在仓库根的 .zh-cn-backup/，实际没有这个目录')
  const kept = (await readdir(backupDir)).filter(name => name.includes('.bak-'))
  assert.ok(kept.length >= 1, '本次落盘应至少留下 1 份备份，实际 ' + kept.length + ' 份')
  assert.ok(kept.length <= 3, '备份份数超过上限 3：' + kept.join(', '))
  await rm(work, { recursive: true, force: true })
})

await test('keepBackups=0 清空全部备份', async () => {
  const { work, zhDir, exec } = await makeRepo()
  for (let i = 1; i <= 3; i += 1) {
    await copyFile(path.join(zhDir, 'strings.xml'), path.join(zhDir, 'strings.xml.bak-2026-03-0' + i + 'T00-00-00-000Z'))
  }
  await tool.execute({ action: 'apply', entries: [{ name: 'learn_more', value: '了解更多信息' }], write: true, keepBackups: 0 }, exec)
  const strays = (await readdir(zhDir)).filter(name => name.includes('.bak-'))
  assert.equal(strays.length, 0, '资源目录里仍剩 ' + strays.length + ' 份')
  const backupDir = path.join(work, '.zh-cn-backup')
  const kept = existsSync(backupDir) ? (await readdir(backupDir)).filter(n => n.includes('.bak-')) : []
  assert.equal(kept.length, 0, '.zh-cn-backup/ 里仍剩 ' + kept.length + ' 份')
  await rm(work, { recursive: true, force: true })
})

await test('写入后文件仍是良构 XML 且内容正确', async () => {
  const { work, zhDir, exec } = await makeRepo()
  await tool.execute({ action: 'apply', entries: [{ name: 'learn_more', value: '了解更多 & 查看' }], write: true }, exec)
  const text = await readFile(path.join(zhDir, 'strings.xml'), 'utf8')
  assert.ok(text.includes('了解更多 &amp; 查看'))
  await rm(work, { recursive: true, force: true })
})

console.log(lines.join(String.fromCharCode(10)))
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILED')
if (failures > 0) process.exitCode = 1
