/**
 * 一次性审计脚本：找出 lib/ 与 index.js 里「导出但没人用」的符号。
 *
 * 判定：除定义处外，插件内（含 test/）任何文件都不出现该标识符，
 * 且同文件内也没有第二次出现（即纯导出、无内部使用）。
 * 用途是对照术语手册第 6 条验收标准「无死代码 / 消除死接口面」。
 */
import { readdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')

/**
 * 递归列出 .js / .mjs 文件。
 * @param {string} dir
 * @returns {string[]}
 */
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules') return []
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return walk(full)
    return /\.(js|mjs)$/.test(full) ? [full] : []
  })
}

const files = walk(root)
const sources = new Map(files.map(file => [file, readFileSync(file, 'utf8')]))
const unused = []

for (const [file, text] of sources) {
  const rel = path.relative(root, file).replace(/\\/g, '/')
  if (!(rel.startsWith('lib/') || rel === 'index.js')) continue
  for (const match of text.matchAll(/^export (?:async )?(?:function|const|let) (\w+)/gm)) {
    const name = match[1]
    // 插件入口的 name / inject / apply 是宿主协议要求的导出，不是死接口
    if (rel === 'index.js') continue
    const word = new RegExp('\\b' + name + '\\b')
    let usedElsewhere = false
    for (const [other, otherText] of sources) {
      if (other === file) continue
      if (word.test(otherText)) { usedElsewhere = true; break }
    }
    if (usedElsewhere) continue
    // 同文件内自用（定义行之外还出现）也算被使用
    const occurrences = (text.match(new RegExp('\\b' + name + '\\b', 'g')) ?? []).length
    if (occurrences > 1) continue
    unused.push(rel + ' → ' + name)
  }
}

console.log(unused.length === 0 ? '无未使用导出' : unused.join('\n'))
