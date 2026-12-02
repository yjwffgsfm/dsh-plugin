/**
 * 从真实仓库推导「首尾空白敏感」的 key。
 *
 * 手工维护 whitespaceSensitive 清单会漏：这次就漏了 bug_report_instructions_suffix
 * （英文带裸前导空格），导致中文把空格丢了也检查不出来。
 * 所以这里把「英文侧首尾带空白、或用引号保白」的条目全数列出来，
 * 用来生成/核对 data/rules.json。
 *
 * 运行：node test/whitespace-report.mjs
 */
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { parseStringsXml } from '../lib/xml.js'

const ROOT = process.env.TSZH_REPO ?? 'D:/项目/tailscale-android'
const base = path.join(ROOT, 'android', 'src', 'main', 'res', 'values', 'strings.xml')
const zhPath = path.join(ROOT, 'android', 'src', 'main', 'res', 'values-zh-rCN', 'strings.xml')

/**
 * 由英文原文判定「该 key 的首尾空白是否必须与英文一致」。
 * @param {{raw:string, value:string}} item
 * @returns {string} 需要的形态：'' / 'L' / 'R' / 'LR'
 */
export function requiredShape(item) {
  const value = item.value
  let left = value.startsWith(' ') || value.startsWith('\u00a0') ? 'L' : ''
  let right = value.endsWith(' ') || value.endsWith('\u00a0') ? 'R' : ''
  return left + right
}

const en = parseStringsXml(readFileSync(base, 'utf8'), 'values').strings
const zh = parseStringsXml(readFileSync(zhPath, 'utf8'), 'values-zh-rCN').strings
const zhByName = new Map(zh.map(item => [item.name, item]))

// 拼接组里显式声明的 shape 优先于「英文侧推导」。
// 理由：中文文案可能有意偏离英文（例如 connect_to_tailnet_suffix 去掉「网络」后
// 只剩句号，英文是 L 带前导空格，中文本就不该带）。这类 key 的空格约束由
// concatenated[].parts[].shape 表达，不该再被本脚本判成「不一致」。
const { loadRuleSet } = await import('../lib/rules.js')
const declaredShape = new Map()
for (const group of loadRuleSet().concatenated ?? []) {
  for (const part of group.parts) {
    if (part.key === undefined) continue
    declaredShape.set(part.key, part.shape ?? '')
  }
}

const rows = []
for (const item of en) {
  if (!item.translatable) continue
  const need = requiredShape(item)
  if (need === '') continue
  const translated = zhByName.get(item.name)
  // 若该 key 在 concatenated 里声明了 shape，则以声明为准（中文有意偏离英文）
  if (declaredShape.has(item.name)) {
    const declared = declaredShape.get(item.name)
    const have = translated === undefined ? '(未译)' : requiredShape(translated)
    const ok = translated !== undefined && declared.split('').every(ch => have.includes(ch))
    rows.push({ name: item.name, need, have, ok, byShape: declared })
    continue
  }
  const have = translated === undefined ? '(未译)' : requiredShape(translated)
  rows.push({ name: item.name, need, have, ok: translated !== undefined && have === need })
}

console.log('英文侧要求保留首尾空白的条目：' + rows.length)
console.log('| key | 英文形态 | 中文形态 | 依据 | 状态 |')
console.log('|---|---|---|---|---|')
for (const row of rows) {
  const basis = row.byShape === undefined ? '英文' : 'shape="' + row.byShape + '"'
  console.log('| ' + row.name + ' | ' + row.need + ' | ' + row.have + ' | ' + basis + ' | ' + (row.ok ? '一致' : '不一致') + ' |')
}
const bad = rows.filter(row => !row.ok)
console.log('')
console.log(bad.length === 0 ? '全部一致。' : bad.length + ' 条不一致：')
for (const row of bad) console.log('  - ' + row.name + ' 英文 ' + row.need + ' / 中文 ' + row.have)

// 与 rules.json 的清单比对，提示应该补进去的 key
const listed = new Set(loadRuleSet().whitespaceSensitive)
// 由 shape 约束的 key 不进 whitespaceSensitive（两套规则不该同时管同一个 key）
const shouldBeListed = new Set(rows.filter(row => row.byShape === undefined).map(row => row.name))
const missing = [...shouldBeListed].filter(name => !listed.has(name))
const stale = [...listed].filter(name => !shouldBeListed.has(name))
console.log('')
if (missing.length > 0) console.log('rules.json 未收录（应补）：' + missing.join(', '))
if (stale.length > 0) console.log('rules.json 收录但英文侧已无空白或已改由 shape 约束（可保留兜底）：' + stale.join(', '))
if (missing.length === 0 && stale.length === 0) console.log('rules.json 与真实文件一致。')
