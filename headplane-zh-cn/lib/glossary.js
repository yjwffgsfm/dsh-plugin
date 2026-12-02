/**
 * 术语与手册查询：给人和模型用同一份答案。
 */
import { readResource } from './resources.js'
import { lookupTerm, termHints, forbiddenHits } from './rules.js'

/**
 * 术语目录（按手册章节分组）。
 * @param {object} glossary
 * @returns {object}
 */
export function termIndex(glossary) {
  const groups = new Map()
  for (const item of glossary.terms ?? []) {
    const key = item.context ?? '其他'
    const list = groups.get(key) ?? []
    list.push({ en: item.en, zh: item.zh, note: item.note ?? '' })
    groups.set(key, list)
  }
  return {
    count: (glossary.terms ?? []).length,
    keepEnglish: glossary.keepEnglish ?? [],
    forbiddenTranslations: glossary.forbiddenTranslations ?? [],
    groups: [...groups.entries()].map(([context, terms]) => ({ context, terms })),
    style: glossary.style ?? {},
  }
}

/**
 * 查一个词；未命中时给出近似建议。
 * @param {string} term
 * @param {object} glossary
 * @param {string} [context]
 * @returns {object}
 */
export function queryTerm(term, glossary, context = '') {
  const hit = lookupTerm(term, glossary, context)
  if (hit !== null) return { found: true, ...hit, hints: [] }

  const lower = term.trim().toLowerCase()
  const suggestions = (glossary.terms ?? [])
    .filter(item => item.en.toLowerCase().includes(lower) || lower.includes(item.en.toLowerCase()))
    .slice(0, 8)
    .map(item => ({ en: item.en, zh: item.zh, context: item.context }))
  const keep = (glossary.keepEnglish ?? []).filter(item => item.toLowerCase().includes(lower))
  return {
    found: false,
    term: term.trim(),
    hints: suggestions,
    keepEnglish: keep,
    note: suggestions.length === 0 && keep.length === 0
      ? '表外新词：先查 Tailscale / Headscale 文档里的英文定义，按文风定译法，再记入术语表。'
      : '',
  }
}

/**
 * 对一段英文给出术语提示。
 * @param {string} text
 * @param {object} glossary
 * @param {string} [context]
 * @returns {object}
 */
export function explainText(text, glossary, context = '') {
  return {
    text,
    hints: termHints(text, glossary, context),
    forbidden: forbiddenHits(text, glossary),
  }
}

const SECTION_PATTERN = /^##\s+(\S+)[^\n]*$/gm

/**
 * 列出手册章节。
 * @returns {Promise<{sections:object[], total:number}>}
 */
export async function handbookIndex() {
  const markdown = await readResource('docs/handbook.zh-CN.md')
  const sections = []
  SECTION_PATTERN.lastIndex = 0
  let match
  while ((match = SECTION_PATTERN.exec(markdown)) !== null) {
    const heading = match[0].replace(/^##\s+/, '').trim()
    const id = match[1]
    const start = match.index + match[0].length
    const rest = markdown.slice(start)
    const endMatch = /^##\s+/m.exec(rest)
    const body = endMatch === null ? rest : rest.slice(0, endMatch.index)
    sections.push({
      id,
      title: heading,
      lines: body.split(/\r?\n/).filter(line => line.trim() !== '').length,
    })
  }
  return { sections, total: sections.length }
}

/**
 * 取一个章节的正文（有界）。
 * @param {string} id
 * @param {number} [maxChars]
 * @returns {Promise<{id:string, title:string, body:string, truncated:boolean}|null>}
 */
export async function handbookSection(id, maxChars = 12000) {
  const markdown = await readResource('docs/handbook.zh-CN.md')
  const lines = markdown.split(/\r?\n/)
  const wanted = id.trim()
  let start = -1
  let title = ''
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (!line.startsWith('## ')) continue
    const heading = line.slice(3).trim()
    const headingId = heading.split(/\s+/)[0]
    if (headingId !== wanted) continue
    start = index + 1
    title = heading
    break
  }
  if (start === -1) return null
  let end = lines.length
  for (let index = start; index < lines.length; index++) {
    if (lines[index].startsWith('## ')) {
      end = index
      break
    }
  }
  const body = lines.slice(start, end).join('\n').trim()
  const truncated = body.length > maxChars
  return {
    id: wanted,
    title,
    body: truncated ? `${body.slice(0, maxChars)}\n\n…（已截断）` : body,
    truncated,
  }
}
