/**
 * 规则集：术语表、禁用译法、不译清单、占位符与拼接白名单。
 * 数据在 data/glossary.json 与 data/rules.json 里，这里只负责加载与查询。
 *
 * 不在这里做模块级缓存：底层的 readResourceSync 已按 mtime 判断是否需要重读。
 * 理由见 docs/adr/0005-rule-hot-reload.md。
 */
import { readJsonSync } from './resources.js'

/**
 * 载入规则集。
 * @returns {{terms:object[], forbidden:object[], untranslatable:object[], whitespaceSensitive:string[], placeholders:object}}
 */
export function loadRuleSet() {
  const glossary = readJsonSync('data/glossary.json')
  const rules = readJsonSync('data/rules.json')
  return {
    terms: glossary.terms ?? [],
    forbidden: glossary.forbidden ?? [],
    untranslatable: glossary.untranslatable ?? [],
    whitespaceSensitive: rules.whitespaceSensitive ?? [],
    concatenated: rules.concatenated ?? [],
    requiredKeys: rules.requiredKeys?.keys ?? [],
    placeholders: rules.placeholders ?? {},
    mdms: rules.mdm ?? {},
    style: rules.style ?? {},
  }
}

/**
 * 术语表索引：英文（小写）→ 词条。
 * @returns {Map<string, object>}
 */
function termIndex() {
  const index = new Map()
  for (const term of loadRuleSet().terms) index.set(String(term.en).toLowerCase(), term)
  return index
}

/**
 * 查一个英文词条。
 * @param {string} word
 * @returns {object|null}
 */
export function queryTerm(word) {
  if (typeof word !== 'string' || word.trim() === '') return null
  return termIndex().get(word.trim().toLowerCase()) ?? null
}

/**
 * 在一个中文译文里查禁用译法。
 * @param {string} text
 * @returns {object[]} 命中的禁用规则
 */
export function forbiddenHits(text) {
  if (typeof text !== 'string' || text === '') return []
  const hits = []
  for (const rule of loadRuleSet().forbidden) {
    if (text.includes(rule.zh)) hits.push(rule)
  }
  return hits
}

/**
 * 用规则里的拼接组把译文还原成界面上实际显示的一句话。
 * 规则里没有声明的 key 直接返回原文值。
 * @param {Set<string>} keywords 该拼接组涉及的 key
 * @param {Map<string,string>} values key → 已反转义的值
 * @param {object[]} groups concatenated 规则
 * @returns {object[]} 每组一行 { id, rendered, note }
 */
export function renderConcatenated(values, groups) {
  const out = []
  for (const group of groups) {
    let text = ''
    for (const part of group.parts) {
      if (part.key === undefined) {
        text += '〔' + (part.label ?? String(part.slot ?? '运行时插入')) + '〕'
        continue
      }
      text += values.get(part.key) ?? ('〔缺 ' + part.key + '〕')
    }
    const shown = text.replace(/&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    out.push({ id: group.id, rendered: shown, note: group.why ?? '', source: group.source ?? '' })
  }
  return out
}

/**
 * 判断一个资源名是否属于「不译」清单。
 * @param {string} name
 * @returns {boolean}
 */
export function isUntranslatable(name) {
  return loadRuleSet().untranslatable.some(entry => entry.name === name)
}

/**
 * 该资源名是否属于「首尾空格敏感」的拼接串。
 * @param {string} name
 * @returns {boolean}
 */
export function isWhitespaceSensitive(name) {
  return loadRuleSet().whitespaceSensitive.includes(name)
}
