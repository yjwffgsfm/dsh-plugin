/**
 * diff：把英文原文与中文译文按 key 并排，标出未同步的变化。
 * 上游加/改/删字符串后，用它挑出真正需要补译的条目。
 */
import { existsSync } from 'node:fs'
import { loadDir, locate, ZH_DIR } from './check.js'
import { placeholdersOf } from './xml.js'

/**
 * 条目摘要。
 * @param {object|null} item
 * @returns {object|null}
 */
function brief(item) {
  if (item === null || item === undefined) return null
  return { value: item.value, line: item.line, placeholders: placeholdersOf(item.value) }
}

/**
 * 比较两种语言的条目。
 * @param {string} root
 * @param {{only?:string}} options only=missing|changed|extra|same
 * @returns {object}
 */
export function diffTree(root, options = {}) {
  const located = locate(root)
  const base = loadDir(located.baseDir, 'values')
  const zh = existsSync(located.zhDir) ? loadDir(located.zhDir, ZH_DIR) : { strings: [], arrays: [] }
  const zhByName = new Map(zh.strings.map(item => [item.name, item]))
  const baseByName = new Map(base.strings.map(item => [item.name, item]))

  const rows = []
  for (const item of base.strings) {
    if (!item.translatable) continue
    const translated = zhByName.get(item.name)
    let kind = 'same'
    if (translated === undefined) kind = 'missing'
    else if (placeholdersOf(item.value).join('|') !== placeholdersOf(translated.value).join('|')) kind = 'changed'
    rows.push({ kind, name: item.name, english: brief(item), chinese: brief(translated) })
  }
  for (const item of zh.strings) {
    if (!baseByName.has(item.name)) rows.push({ kind: 'extra', name: item.name, english: null, chinese: brief(item) })
  }

  const only = typeof options.only === 'string' && options.only !== '' ? options.only : null
  const filtered = only === null ? rows : rows.filter(row => row.kind === only)
  const tally = { same: 0, missing: 0, changed: 0, extra: 0 }
  for (const row of rows) tally[row.kind] += 1

  return {
    status: 'ok',
    root,
    summary: '英文 ' + (tally.same + tally.missing + tally.changed) + ' 条：一致 ' + tally.same + '，未译 ' + tally.missing + '，占位符有变 ' + tally.changed + '，多余 ' + tally.extra,
    counts: tally,
    rows: filtered,
  }
}
