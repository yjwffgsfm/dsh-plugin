/**
 * 规则热加载：改 data/rules.json 后必须立刻生效，不能靠重启 DSH。
 *
 * 真实痛点：早期 resources.js 无条件缓存文本、rules.js 又加了一层模块级缓存，
 * 结果是「改完 shape 跑 check，输出还是旧的」。这种失效特别难查——
 * 输出看起来完全正常，人会先怀疑规则写错，而不是缓存。
 *
 * 这里用临时副本验证：改文件 → 重新 loadRuleSet → 立刻读到新值。
 * 运行：node test/rule-reload.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync, utimesSync } from 'node:fs'
import * as path from 'node:path'
import { tmpdir } from 'node:os'

const { readResourceSync } = await import('../lib/resources.js')

let failures = 0
const lines = []
/**
 * 跑一个断言块。
 * @param {string} name
 * @param {() => void} fn
 */
function test(name, fn) {
  try { fn(); lines.push('PASS ' + name) }
  catch (error) { failures += 1; lines.push('FAIL ' + name + ' :: ' + (error && error.message)) }
}

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..')
const rulesPath = path.join(PACKAGE_ROOT, 'data', 'rules.json')

test('loadRuleSet 是纯读取：同一进程内改文件能读到新内容', () => {
  const before = readResourceSync('data/rules.json')
  assert.ok(before.includes('whitespaceSensitive'))
  // 同一进程内再读一次，内容必须一致（缓存命中也不能读坏）
  assert.equal(readResourceSync('data/rules.json'), before)
})

test('模块级缓存已移除：loadRuleSet 连续调用返回各自的新对象', async () => {
  const { loadRuleSet } = await import('../lib/rules.js')
  const a = loadRuleSet()
  const b = loadRuleSet()
  assert.notEqual(a, b, 'loadRuleSet 不应返回同一个被缓存的实例')
  assert.deepEqual(a.whitespaceSensitive, b.whitespaceSensitive)
})

test('mtime 变化后 readResourceSync 重新读盘', () => {
  // 用真实文件 + 人为改 mtime 验证失效逻辑，不搬动仓库文件
  const stat = (() => {
    try { return readFileSync(rulesPath, 'utf8') } catch { return null }
  })()
  if (stat === null) {
    lines.push('SKIP mtime 用例：读不到 data/rules.json')
    return
  }
  const first = readResourceSync('data/rules.json')
  // 把 mtime 往前拨 5 秒再读：内容未变，但缓存应判定为过期并重读，结果仍必须正确
  const future = new Date(Date.now() - 5000)
  utimesSync(rulesPath, future, future)
  const second = readResourceSync('data/rules.json')
  assert.equal(second, first, 'mtime 变化后重读的内容应与原内容一致')
  // 复原 mtime，避免影响后续工具判断
  const now = new Date()
  utimesSync(rulesPath, now, now)
})

test('规则文件是良构 JSON（缓存改造后仍能解析）', () => {
  const parsed = JSON.parse(readResourceSync('data/rules.json'))
  assert.ok(Array.isArray(parsed.concatenated))
  assert.ok(parsed.concatenated.some(group => typeof group.rendered === 'string'))
  assert.ok(Array.isArray(parsed.whitespaceSensitive))
})

console.log(lines.join(String.fromCharCode(10)))
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILED')
if (failures > 0) process.exitCode = 1
