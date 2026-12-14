/**
 * 规则与术语：读取 data/ 下的资产，提供「这条文案该不该翻」、「这个路径能不能写」、
 * 「这个词该译成什么」三类判定。扫描、校验、写入、技能共用同一份数据。
 */
import { readFile } from 'node:fs/promises'
import { readJsonResource } from './resources.js'

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const LATIN = /[A-Za-z]/

/** 文案里常见的功能词，用于判断「像不像一句给人看的话」。 */
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'to', 'is', 'are', 'was', 'were', 'be', 'been', 'this', 'that', 'these', 'those',
  'you', 'your', 'yours', 'we', 'our', 'it', 'its', 'of', 'in', 'on', 'at', 'for', 'with', 'from',
  'and', 'or', 'not', 'no', 'has', 'have', 'had', 'can', 'cannot', "can't", "don't", "doesn't",
  'will', 'would', 'should', 'must', 'may', 'might', 'when', 'before', 'after', 'already', 'only',
  'please', 'try', 'never', 'every', 'any', 'all', 'some', 'more', 'most', 'less', 'than', 'then',
  'there', 'here', 'if', 'so', 'but', 'by', 'as', 'up', 'down', 'out', 'into', 'about', 'per',
  'using', 'use', 'used', 'make', 'made', 'need', 'needs', 'want', 'wants', 'got', 'get', 'gets',
])

let cachedRules = null
let cachedGlossary = null

/**
 * 判断字符串是不是一串样式工具名（Tailwind 一类），而不是给人看的句子。
 * 依据 token 形态：断点前缀、连字符工具名、任意值方括号、斜杠修饰的占比。
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeUtilityList(text) {
  const tokens = text.split(/\s+/).filter(Boolean)
  if (tokens.length < 2) return false
  let utility = 0
  for (const token of tokens) {
    if (!/^[-a-z0-9:.[\]&>!#/]+$/.test(token)) continue
    if (/[:/[\]-]/.test(token) || /[&>]/.test(token) || /^\d/.test(token)) utility += 1
  }
  return utility / tokens.length >= 0.6
}

/**
 * 读取并缓存基础规则。
 * @returns {Promise<object>}
 */
async function baseRules() {
  if (cachedRules === null) cachedRules = await readJsonResource('data/rules.json')
  return cachedRules
}

/**
 * 读取并缓存术语表。
 * @returns {Promise<object>}
 */
async function baseGlossary() {
  if (cachedGlossary === null) cachedGlossary = await readJsonResource('data/glossary.json')
  return cachedGlossary
}

/**
 * 深合并规则：用户文件里的数组追加、对象递归合并、标量覆盖。
 * @param {any} base
 * @param {any} extra
 * @returns {any}
 */
function mergeDeep(base, extra) {
  if (Array.isArray(base) && Array.isArray(extra)) return [...base, ...extra]
  if (base && extra && typeof base === 'object' && typeof extra === 'object'
    && !Array.isArray(base) && !Array.isArray(extra)) {
    const out = { ...base }
    for (const [key, value] of Object.entries(extra)) {
      out[key] = key in out ? mergeDeep(out[key], value) : value
    }
    return out
  }
  return extra === undefined || extra === null ? base : extra
}

/**
 * 读取用户附加规则文件（可覆盖/追加）。
 * @param {string|undefined} file
 * @returns {Promise<object|null>}
 */
async function readOptionalJson(file) {
  if (typeof file !== 'string' || file.trim() === '') return null
  const raw = await readFile(file, 'utf8')
  return JSON.parse(raw)
}

/**
 * 组装本次运行使用的完整规则集与术语表。
 * @param {{userRulesPath?:string, glossaryPath?:string}} options
 * @returns {Promise<{rules:object, glossary:object, hazards:object[], whitelist:object[]}>}
 */
export async function loadRuleSet(options = {}) {
  const rules = mergeDeep(await baseRules(), await readOptionalJson(options.userRulesPath))
  const glossary = mergeDeep(await baseGlossary(), await readOptionalJson(options.glossaryPath))

  const hazards = (rules.hazards ?? []).map((hazard) => ({
    ...hazard,
    regex: hazard.match === undefined ? null : new RegExp(hazard.match, 'g'),
  }))
  const whitelist = (rules.whitelistPatterns ?? []).map((item) => ({
    ...item,
    regex: new RegExp(item.pattern),
  }))
  return { rules, glossary, hazards, whitelist }
}

/**
 * 是否包含中文。
 * @param {string} value
 * @returns {boolean}
 */
function hasChinese(value) {
  return CJK.test(value)
}

/**
 * 判断字符串是否像「给人看的一句话」。
 * @param {string} value
 * @returns {boolean}
 */
export function looksLikeProse(value) {
  const text = value.trim()
  if (text.length < 4) return false
  if (!LATIN.test(text)) return false
  // 样式工具名、CSS 声明不是给人看的句子，先排除再按词数判断。
  if (looksLikeUtilityList(text)) return false
  if (/^[a-z-]+\s*:\s*\S.*$/.test(text)) return false
  const words = text.split(/[\s]+/).filter(Boolean)
  const hasSentenceWord = words.some(word => STOP_WORDS.has(word.toLowerCase().replace(/[^a-z']/g, '')))
  if (words.length >= 2 && hasSentenceWord) return true
  if (words.length >= 3) return true
  // 单句但带句末标点
  if (/[.!?]["')\]]?$/.test(text) && words.length >= 2) return true
  // 单词标题形式：Contact support / Access keys（首字母大写、无标点）
  if (words.length >= 1 && /^[A-Z][A-Za-z0-9'’-]*(?:\s+[A-Za-z0-9'’.-]+)*$/.test(text) && text.length >= 8) {
    return true
  }
  return false
}

/**
 * 判定一条字符串要不要翻。
 * @param {string} raw 原始字符串内容
 * @param {{context?:string}} [options] context: 'jsx-text'|'jsx-attr'|'prop-label'|'string'|'template'|'server-message'
 * @returns {{category:'translate'|'whitelist'|'hazard'|'identifier'|'chinese'|'empty', reason:string, confidence:'high'|'medium'|'low', hazard?:object}}
 */
export function classifyValue(raw, ruleSet, options = {}) {
  const value = String(raw)
  const text = value.trim()
  const context = options.context ?? 'string'
  if (text.length === 0) {
    return { category: 'empty', reason: '空字符串', confidence: 'low' }
  }
  if (hasChinese(text)) {
    return { category: 'chinese', reason: '已含中文', confidence: 'high' }
  }
  if (!LATIN.test(text)) {
    return { category: 'identifier', reason: '不含字母（数字、符号或占位）', confidence: 'high' }
  }

  const hazard = findHazard(text, ruleSet)
  if (hazard !== null) {
    return {
      category: 'hazard',
      reason: hazard.reason,
      confidence: 'high',
      hazard,
    }
  }

  for (const item of ruleSet.whitelist) {
    // 界面文本语境下，「小写标识符」这条不能先于文案判定命中：
    // 夹在标签之间的 `or`、属性里的 `Online` 都是文案，不是枚举值。
    const uiContext = context === 'jsx-text' || context === 'bare-text'
      || context === 'prop-label' || context === 'server-message' || context === 'jsx-attr'
    if (item.id === 'identifier' && uiContext) continue
    if (item.regex.test(text)) {
      return { category: 'whitelist', reason: item.reason, confidence: 'high' }
    }
  }

  const example = (ruleSet.rules.exampleValues ?? []).find(candidate => candidate === text)
  if (example !== undefined) {
    return { category: 'whitelist', reason: '示例值，按约定保留', confidence: 'high' }
  }

  if (context === 'jsx-text' || context === 'bare-text') {
    // 裸文本常常就是连接词（手册 §6.2 的 `or`），不能按长度筛掉。
    const connective = /^(?:or|and|to|of|in|on|by|with|then)$/i.test(text)
    const prose = connective || looksLikeProse(text) || /^[A-Za-z][A-Za-z ,.'’!?-]{3,}$/.test(text)
    return prose
      ? { category: 'translate', reason: '标签之间的可见文本', confidence: 'high' }
      : { category: 'identifier', reason: '不含可译文本', confidence: 'medium' }
  }

  if (context === 'prop-label' || context === 'server-message' || context === 'jsx-attr') {
    // 属性值与界面标签几乎总是文案：首字母大写、含空格或像句子都算。
    const prose = looksLikeProse(text) || /^[A-Z]/.test(text) || /\s/.test(text.trim())
    if (prose) {
      return {
        category: 'translate',
        reason: context === 'prop-label'
          ? '数组/对象里的界面标签'
          : context === 'server-message'
            ? '会显示在界面上的消息'
            : '可见/无障碍属性文本',
        confidence: 'high',
      }
    }
    return { category: 'whitelist', reason: '属性值为示例值或标识符', confidence: 'medium' }
  }

  // 普通字符串：靠形态判断
  if (/var\(--|\b\d+px\b|::[a-z-]+|^&\./.test(text)) {
    return { category: 'identifier', reason: '样式值', confidence: 'high' }
  }
  // HTTP 头名、CSS 属性式的大小写连写（Content-Type、Set-Cookie）不是文案。
  if (/^(?:[A-Z][A-Za-z]*-)+[A-Z][A-Za-z]*$/.test(text)) {
    return { category: 'identifier', reason: '协议字段名', confidence: 'high' }
  }
  if (/^[a-z][a-zA-Z0-9_]*$/.test(text)) {
    return { category: 'identifier', reason: 'camelCase 标识符', confidence: 'high' }
  }
  if (/^[A-Z][a-zA-Z0-9]*$/.test(text) && text.length <= 24) {
    return { category: 'identifier', reason: '常量名风格', confidence: 'medium' }
  }
  if (looksLikeProse(text)) {
    return { category: 'translate', reason: '像一句给人看的话', confidence: 'medium' }
  }
  return { category: 'identifier', reason: '不像文案', confidence: 'medium' }
}

/**
 * 匹配危险串。
 * @param {string} text
 * @param {{rules:object, hazards:object[]}} ruleSet
 * @returns {object|null}
 */
export function findHazard(text, ruleSet) {
  for (const hazard of ruleSet.hazards ?? []) {
    if (hazard.regex !== null) {
      hazard.regex.lastIndex = 0
      if (hazard.regex.test(text)) return hazard
      continue
    }
    if (text.includes(hazard.text)) return hazard
  }
  return null
}

/**
 * 判断一个相对路径是否受保护（不可写入）。
 * @param {string} relativePath 相对仓库根，使用 `/`
 * @param {object} rules
 * @returns {{protected:boolean, reason?:string, prefix?:string}}
 */
export function protectionOf(relativePath, rules) {
  const normalized = relativePath.replace(/\\/g, '/')
  for (const item of rules.protectedPaths ?? []) {
    const prefix = item.prefix.replace(/\\/g, '/')
    if (normalized === prefix || normalized.startsWith(prefix)) {
      return { protected: true, reason: item.reason, prefix }
    }
  }
  return { protected: false }
}

/**
 * 归属模块名。
 * @param {string} relativePath
 * @param {object} rules
 * @returns {string}
 */
export function moduleOf(relativePath, rules) {
  const normalized = relativePath.replace(/\\/g, '/')
  for (const item of rules.scan?.moduleOf ?? []) {
    if (new RegExp(item.match).test(normalized)) return item.module
  }
  return '其他'
}

/**
 * 模块排序权重。
 * @param {string} module
 * @param {object} rules
 * @returns {number}
 */
export function moduleOrder(module, rules) {
  const order = rules.scan?.moduleOrder ?? []
  const index = order.indexOf(module)
  return index === -1 ? order.length : index
}

/**
 * 术语查询：精确词条 → 语境覆盖 → 无命中。
 * @param {string} term
 * @param {object} glossary
 * @param {string} [contextText] 用于语境覆盖判断的邻近文本（文件路径或句子）
 * @returns {{en:string, zh:string, context?:string, note?:string, exact:boolean, overriddenBy?:string}|null}
 */
export function lookupTerm(term, glossary, contextText = '') {
  const needle = term.trim()
  if (needle === '') return null
  const lower = needle.toLowerCase()

  const exact = (glossary.terms ?? []).find(item => item.en.toLowerCase() === lower)
  if (exact !== undefined) {
    const override = overrideFor(exact.en, glossary, contextText)
    if (override !== null) return override
    return { ...exact, exact: true }
  }

  // 复数/别名：词条 en 是查询词的前缀主词时也给出提示
  const partial = (glossary.terms ?? []).find(item => {
    const en = item.en.toLowerCase()
    return en.endsWith('s') && en.slice(0, -1) === lower
  })
  if (partial !== undefined) {
    const override = overrideFor(partial.en, glossary, contextText)
    if (override !== null) return override
    return { ...partial, exact: false }
  }

  const keep = (glossary.keepEnglish ?? []).find(item => item.toLowerCase() === lower)
  if (keep !== undefined) {
    return { en: keep, zh: keep, note: '保留英文专名', exact: true }
  }
  return null
}

/**
 * 语境覆盖。
 * @param {string} en
 * @param {object} glossary
 * @param {string} contextText
 * @returns {object|null}
 */
function overrideFor(en, glossary, contextText) {
  if (contextText === '') return null
  const rule = (glossary.contextOverrides ?? []).find(item => item.en.toLowerCase() === en.toLowerCase())
  if (rule === undefined) return null
  const haystack = contextText.toLowerCase()
  for (const branch of rule.cases ?? []) {
    if (new RegExp(branch.when, 'i').test(haystack)) {
      return {
        en: rule.en,
        zh: branch.zh,
        note: rule.note,
        exact: true,
        overriddenBy: branch.when,
      }
    }
  }
  return null
}

/**
 * 为一段英文原文给出术语提示（最长匹配，最多 4 条）。
 * @param {string} raw
 * @param {object} glossary
 * @param {string} contextText
 * @returns {{en:string, zh:string, note?:string}[]}
 */
export function termHints(raw, glossary, contextText = '') {
  const hits = []
  const seen = new Set()
  const sorted = [...(glossary.terms ?? [])].sort((left, right) => right.en.length - left.en.length)
  const lower = raw.toLowerCase()
  for (const item of sorted) {
    const en = item.en.toLowerCase()
    if (en.length < 3) continue
    if (seen.has(en)) continue
    if (!new RegExp(`(^|[^a-z0-9])${escapeRegExp(en)}($|[^a-z0-9])`, 'i').test(lower)) continue
    const resolved = overrideFor(item.en, glossary, contextText) ?? item
    hits.push({ en: item.en, zh: resolved.zh, note: resolved.note })
    seen.add(en)
    if (hits.length >= 4) break
  }
  return hits
}

/**
 * 正则转义。
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 禁用译法检查：返回命中的规则。
 * @param {string} chineseText
 * @param {object} glossary
 * @returns {object[]}
 */
export function forbiddenHits(chineseText, glossary) {
  const hits = []
  for (const item of glossary.forbiddenTranslations ?? []) {
    if (item.bad && chineseText.includes(item.bad)) hits.push(item)
  }
  return hits
}
