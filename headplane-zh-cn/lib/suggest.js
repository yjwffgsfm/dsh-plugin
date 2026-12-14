/**
 * 按术语表生成可直接提交的替换条目。
 * 只处理加引号的字面量（`"Last seen"` 一类），JSX 裸文本仍需手写条目：
 * 裸文本的边界要连着标签一起匹配，猜错会改坏结构。
 */
import { readFile } from 'node:fs/promises'
import * as path from 'node:path'

/**
 * 统计子串出现次数。
 * @param {string} text
 * @param {string} needle
 * @returns {number}
 */
function countOccurrences(text, needle) {
  let count = 0
  let index = text.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = text.indexOf(needle, index + needle.length)
  }
  return count
}

/**
 * 从扫描结果与术语表生成条目。
 * @param {string} root
 * @param {object} scan
 * @param {object} glossary
 * @param {{limit?:number}} [options]
 * @returns {Promise<{entries:object[], skipped:object[]}>}
 */
export async function suggestGlossaryEdits(root, scan, glossary, options = {}) {
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 300
  const translations = new Map()
  for (const term of glossary.terms ?? []) {
    if (typeof term.en === 'string' && typeof term.zh === 'string') translations.set(term.en, term.zh)
  }

  const entries = []
  const skipped = []
  const seen = new Set()
  const files = new Map()

  for (const finding of scan.findings ?? []) {
    if (finding.category !== 'translate') continue
    const zh = translations.get(finding.value)
    if (zh === undefined) continue
    if (!files.has(finding.file)) {
      const text = await readFile(path.join(root, finding.file), 'utf8').catch(() => null)
      files.set(finding.file, text)
    }
    const text = files.get(finding.file)
    if (text === null) continue

    const find = `"${finding.value}"`
    const key = `${finding.file}\u0000${find}`
    if (seen.has(key)) continue
    const count = countOccurrences(text, find)
    if (count === 0) {
      skipped.push({ file: finding.file, value: finding.value, reason: '不是加引号的字面量' })
      continue
    }
    seen.add(key)
    if (entries.length >= limit) continue
    entries.push({ file: finding.file, find, replace: `"${zh}"`, count })
  }

  entries.sort((a, b) => (a.file === b.file ? a.find.localeCompare(b.find) : a.file.localeCompare(b.file)))
  return { entries, skipped }
}
