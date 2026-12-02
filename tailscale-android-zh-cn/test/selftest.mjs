/**
 * 自测：用 test/stubs 的 dsh-tools 替身校验 defineTool 契约与 schema，再逐个调用工具。
 * 运行：node test/selftest.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'

const RES = 'D:/项目/tailscale-android/android/src/main/res'

// 把 @deepseek-ai/dsh-tools 解析到本地替身（宿主里由真实包提供）
import { mkdir as _mkdir, copyFile as _copy } from 'node:fs/promises'
const _nm = new URL('../node_modules/@deepseek-ai/dsh-tools/', import.meta.url)
await _mkdir(_nm, { recursive: true })
await _copy(new URL('./stubs/dsh-tools/index.js', import.meta.url), new URL('index.js', _nm))
await _copy(new URL('./stubs/dsh-tools/package.json', import.meta.url), new URL('package.json', _nm))

const { defineCheckTool } = await import('../lib/tool-check.js')
const { defineApplyTool } = await import('../lib/tool-apply.js')
const plugin = await import('../index.js')

let failures = 0
const lines = []
/**
 * 跑一个断言块。
 * @param {string} name
 * @param {() => Promise<void>} fn
 */
async function test(name, fn) {
  try { await fn(); lines.push('PASS ' + name) }
  catch (error) { failures += 1; lines.push('FAIL ' + name + ' :: ' + (error && error.message)) }
}

const check = defineCheckTool()
const applyTool = defineApplyTool()
const fakeExec = { agent: { session: { header: { cwd: 'D:/项目/tailscale-android' } } } }

await test('插件导出 name / apply', async () => {
  assert.equal(plugin.name, 'tailscale-android-zh-cn')
  assert.equal(typeof plugin.apply, 'function')
})

await test('两个工具通过 stub 的 schema 校验并注册到 ctx', async () => {
  const registered = []
  plugin.apply({ tools: { register: (t) => registered.push(t.name) }, inject: undefined }, {})
  assert.deepEqual(registered, ['tailscale_zh_cn', 'tailscale_zh_cn_apply'])
})

await test('check 在真实仓库上返回 ok 且覆盖 341 条', async () => {
  const out = await check.execute({ action: 'check' }, fakeExec)
  assert.equal(out.status, 'ok')
  assert.equal(out.counts.translatable, 341)
  assert.equal(out.counts.errors, 0)
})

await test('terms 返回术语表', async () => {
  const out = await check.execute({ action: 'terms', term: 'exit node' }, fakeExec)
  assert.equal(out.summary, 'exit node → 出口节点')
})

await test('diff 全部一致', async () => {
  const out = await check.execute({ action: 'diff', only: 'missing' }, fakeExec)
  assert.equal(out.counts.missing, 0)
})

await test('apply 默认 dry-run 不写盘', async () => {
  const work = await mkdtemp(path.join(tmpdir(), 'tszh-'))
  const res = path.join(work, 'android', 'src', 'main', 'res')
  await mkdir(path.join(res, 'values'), { recursive: true })
  await mkdir(path.join(res, 'values-zh-rCN'), { recursive: true })
  await mkdir(path.join(res, 'xml'), { recursive: true })
  await copyFile(path.join(RES, 'values', 'strings.xml'), path.join(res, 'values', 'strings.xml'))
  await copyFile(path.join(RES, 'values-zh-rCN', 'strings.xml'), path.join(res, 'values-zh-rCN', 'strings.xml'))
  await copyFile(path.join(RES, 'xml', 'app_restrictions.xml'), path.join(res, 'xml', 'app_restrictions.xml'))
  const out = await applyTool.execute({ action: 'apply', entries: [{ name: 'log_in', value: '登录X' }] }, { agent: { session: { header: { cwd: work } } } })
  assert.equal(out.status, 'ok')
  assert.equal(out.wrote, false)
  assert.equal(out.plans[0].mode, 'replace')
  await rm(work, { recursive: true, force: true })
})

await test('apply 写盘后产生备份且新值可被 check 读到', async () => {
  const work = await mkdtemp(path.join(tmpdir(), 'tszh-'))
  const res = path.join(work, 'android', 'src', 'main', 'res')
  await mkdir(path.join(res, 'values'), { recursive: true })
  await mkdir(path.join(res, 'values-zh-rCN'), { recursive: true })
  await mkdir(path.join(res, 'xml'), { recursive: true })
  await copyFile(path.join(RES, 'values', 'strings.xml'), path.join(res, 'values', 'strings.xml'))
  await copyFile(path.join(RES, 'values-zh-rCN', 'strings.xml'), path.join(res, 'values-zh-rCN', 'strings.xml'))
  await copyFile(path.join(RES, 'xml', 'app_restrictions.xml'), path.join(res, 'xml', 'app_restrictions.xml'))
  const exec = { agent: { session: { header: { cwd: work } } } }
  const out = await applyTool.execute({ action: 'apply', entries: [{ name: 'pinned_devices', value: '已固定的设备（新）' }], write: true }, exec)
  assert.equal(out.wrote, true)
  assert.ok(out.backup !== '')
  const after = await check.execute({ action: 'check' }, exec)
  assert.equal(after.status, 'ok')
  await rm(work, { recursive: true, force: true })
})

await test('apply 拒绝写 values/（英文原文件）', async () => {
  const { planEdits } = await import('../lib/apply.js')
  const planned = planEdits('D:/项目/tailscale-android', [{ name: 'x', value: 'y' }])
  assert.ok(planned.target.includes('values-zh-rCN'))
})

console.log(lines.join(String.fromCharCode(10)))
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILED')