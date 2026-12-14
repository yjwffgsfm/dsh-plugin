/**
 * 扫描：遍历 Headplane 的 app/ 目录，挑出「会出现在界面上的英文」。
 *
 * 覆盖手册列出的全部位置，并对已知漏抓点做了加固：
 *  - JSX 属性（title/description/label/submitLabel/alt/aria-label/aria-description/placeholder）
 *  - 标签之间的文本（含跨行，靠遮罩源码避免匹配到属性值）
 *  - 整行裸文本（手册 §6.2 的 `or`，前后都是标签）
 *  - 数组/对象里的 label / title（手册 §9.17）
 *  - 模板字符串的静态片段（插值 `${}` 之内不当文案）
 *  - ok() / invalid() / ActionError() / disabled() / PageError / new Error() 文案
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { analyze, maskedSource, positionOf } from './lexer.js'
import {
  classifyValue,
  moduleOf,
  moduleOrder,
  termHints,
  findHazard,
  protectionOf,
} from './rules.js'

/** 文件顶部的指令字符串，不是文案。 */
const DIRECTIVES = new Set(['use server', 'use client', 'use strict'])

/** 单独占一行的 JS 关键字：不是界面文案。 */
const JS_KEYWORDS = new Set([
  'return', 'const', 'let', 'var', 'export', 'import', 'default', 'async', 'await', 'else',
  'if', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally',
  'throw', 'new', 'class', 'extends', 'interface', 'type', 'function', 'from', 'as', 'of',
  'else', 'do', 'in', 'delete', 'typeof', 'instanceof', 'void', 'yield', 'super', 'this',
])

/** 日志调用前缀：命中就跳过其参数，日志不是文案。 */
const LOG_CALL_PREFIXES = ['console', 'log', 'logger', 'ctx.logger']

/** 识别 JSX 文本属性时允许的属性名。 */
const TEXT_ATTRIBUTES = new Set([
  'title',
  'description',
  'label',
  'submitLabel',
  'alt',
  'aria-label',
  'aria-description',
  'placeholder',
])

/** 数组/对象里被当作界面标签的键。 */
const LABEL_KEYS = new Set([
  'title',
  'label',
  'description',
  'submitLabel',
  'aria-label',
  'aria-description',
  'placeholder',
  'alt',
  'message',
  'hint',
  'caption',
  'heading',
  'empty',
  'text',
  'content',
  'subtitle',
  'tooltip',
])

/**
 * 值是代码而非文案的属性：命中就跳过，避免把 className、路由参数当文案。
 */
const CODE_ATTRIBUTES = new Set([
  'className',
  'class',
  'style',
  'id',
  'htmlFor',
  'href',
  'to',
  'src',
  'srcSet',
  'name',
  'type',
  'key',
  'ref',
  'role',
  'tabIndex',
  'target',
  'rel',
  'method',
  'action',
  'autoComplete',
  'inputMode',
  'pattern',
  'min',
  'max',
  'step',
  'size',
  'width',
  'height',
  'viewBox',
  'fill',
  'stroke',
  'd',
  'xmlns',
  'as',
  'variant',
  'color',
  'kind',
  'intent',
  'value',
  'defaultValue',
  'accept',
  'multiple',
  'disabled',
  'required',
  'checked',
  'readOnly',
  'autoFocus',
])

/**
 * 判断属性名是否应当整段跳过（代码属性、data-*、on* 事件、aria 状态枚举）。
 * @param {string} attribute
 * @returns {boolean}
 */
function isCodeAttribute(attribute) {
  if (CODE_ATTRIBUTES.has(attribute)) return true
  if (attribute.startsWith('data-')) return true
  if (/^on[A-Z]/.test(attribute)) return true
  if (attribute.startsWith('aria-') && attribute !== 'aria-label' && attribute !== 'aria-description') return true
  return false
}

/** 会显示在界面上的服务端消息调用。 */
const MESSAGE_CALLS = new Set([
  'ok',
  'invalid',
  'ActionError',
  'disabled',
  'PageError',
  'headscaleErrorMessage',
])

/** 代码片段特征：出现这些词或符号的「标签文本」其实是类型声明或表达式。 */
const CODE_TOKENS = /\b(?:void|const|let|var|return|export|import|function|interface|type|extends|implements|async|await|new|typeof|undefined)\b/
const CODE_PUNCTUATION = /[;{}]|=>|===|!==|\?\?|&&|\|\|/

/**
 * 判断从 `>…<` 之间取出的片段是不是代码，而不是标签文本。
 * TypeScript 的泛型 `Record<string, string>` 与 JSX 的 `<p>` 在遮罩后的源码里长得一样。
 * @param {string} value
 * @returns {boolean}
 */
function looksLikeCodeFragment(value) {
  const text = value.trim()
  if (text === '') return true
  if (CODE_TOKENS.test(text)) return true
  if (CODE_PUNCTUATION.test(text)) return true
  if (/[(,=?:|&+\-*/]$/.test(text)) return true
  if (/^[;:,.()[\]<>=?+\-*/&|]/.test(text)) return true
  return false
}

/** 日志调用：参数是给日志看的，不是给界面看的。 */
const LOG_LINE = /\blog(?:\.(?:trace|debug|info|warn|error|fatal)|OidcError|LoginOidcError)\s*\(/

/** 只进日志、不上界面的开发者错误。 `ActionError` 不在此列，它是给界面看的。 */
const DEVELOPER_ERROR = /new Error\s*\(/

/** 值一定是代码的键：字体族、CSS 变量一类。 */
const CODE_KEYS = new Set(['fontFamily', 'font', 'family', 'src', 'key', 'id'])

/** 比较 / 匹配调用：字面量是判定依据，翻了逻辑就坏。 */
const COMPARE_LINE = /\.(?:includes|startsWith|endsWith|match|test|indexOf)\s*\(/

/** 响应与协议头：字面量会写进 HTTP，不是文案。 */
const RESPONSE_LINE = /(?:headers\.set|new Response|statusText|Content-Type)/

/** 命令行示例：翻了就复制不出能跑的命令。 */
const COMMAND_TEXT = /^[a-z][a-z0-9-]+\s+[a-z0-9-]+[\s\S]*--/

/** 成员表达式占一行时是代码。 */
const MEMBER_EXPRESSION = /^[a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/

/**
 * 取偏移所在的一行。
 * @param {string} text
 * @param {number} index
 * @returns {string}
 */
function lineAt(text, index) {
  const start = text.lastIndexOf('\n', index) + 1
  const end = text.indexOf('\n', index)
  return text.slice(start, end === -1 ? undefined : end)
}

/**
 * 取偏移附近若干行，用于识别跨行书写的调用。
 * @param {string} text
 * @param {number} index
 * @param {number} lines
 * @returns {string}
 */
function lineWindowAt(text, index, lines) {
  const lineStart = text.lastIndexOf('\n', index)
  let from = lineStart === -1 ? 0 : lineStart + 1
  for (let i = 0; i < lines; i += 1) {
    if (from === 0) return text.slice(0, text.indexOf('\n', index) === -1 ? undefined : text.indexOf('\n', index))
    const previous = text.lastIndexOf('\n', from - 2)
    if (previous === -1) {
      from = 0
      break
    }
    from = previous + 1
  }
  const end = text.indexOf('\n', index)
  return text.slice(from, end === -1 ? undefined : end)
}

/**
 * 稳定发现项 id。
 * @param {string} file
 * @param {number} offset
 * @param {string} value
 * @returns {string}
 */
function findingId(file, offset, value) {
  return createHash('sha1').update(`${file}:${offset}:${value}`).digest('hex').slice(0, 12)
}

/**
 * 从 `index` 往前找最近的属性名 / 对象键。
 * @param {string} source
 * @param {Uint8Array} states
 * @param {number} index
 * @param {string} operator `=` 或 `:`
 * @returns {string|null}
 */
function keyBefore(source, states, index, operator) {
  let i = index - 1
  while (i >= 0 && (source[i] === ' ' || source[i] === '\t' || source[i] === '\n' || source[i] === '\r')) i -= 1
  if (operator === '=') {
    if (source[i] !== '=') return null
    i -= 1
    while (i >= 0 && /\s/.test(source[i])) i -= 1
    if (source[i] === '}') return null
    // 属性名可能带引号
    if (source[i] === '"' || source[i] === "'") {
      const quote = source[i]
      if (states[i] !== 0) {
        // 属性名本身是字符串（如 "aria-label"），跳过
      }
      i -= 1
      while (i >= 0 && source[i] !== quote) i -= 1
      if (i < 0) return null
      i -= 1
    }
  } else {
    if (source[i] !== ':') return null
    i -= 1
    while (i >= 0 && /\s/.test(source[i])) i -= 1
    if (source[i] === '"' || source[i] === "'") {
      const quote = source[i]
      i -= 1
      while (i >= 0 && source[i] !== quote) i -= 1
      if (i < 0) return null
      i -= 1
    }
  }
  while (i >= 0 && /\s/.test(source[i])) i -= 1
  const end = i + 1
  while (i >= 0 && /[A-Za-z0-9_$-]/.test(source[i])) i -= 1
  const name = source.slice(i + 1, end)
  return name === '' ? null : name
}

/**
 * 找出字符串前面的调用名，含成员访问链（`console.error(...)` → `console.error`）。
 * @param {string} source
 * @param {Uint8Array} states
 * @param {number} index
 * @returns {string|null}
 */
function callNameBefore(source, states, index) {
  let i = index - 1
  while (i >= 0 && /\s/.test(source[i])) i -= 1
  if (source[i] === '{' || source[i] === '[') return null
  if (source[i] !== '(') return null
  i -= 1
  const chain = []
  // 逐段往回收 `a.b.c`，最多四段
  for (let depth = 0; depth < 4; depth += 1) {
    while (i >= 0 && /\s/.test(source[i])) i -= 1
    const end = i + 1
    while (i >= 0 && /[A-Za-z0-9_$]/.test(source[i])) i -= 1
    const name = source.slice(i + 1, end)
    if (name === '') break
    chain.unshift(name)
    if (source[i] !== '.') break
    i -= 1
  }
  return chain.length === 0 ? null : chain.join('.')
}

/**
 * 把模板正文按 `${...}` 切成静态片段，并给每个片段的偏移。
 * @param {string} value 模板内容（不含反引号）
 * @param {number} baseOffset 模板内容在源码中的起始偏移
 * @returns {{text:string, offset:number}[]}
 */
function templateSegments(value, baseOffset) {
  const segments = []
  let depth = 0
  let current = ''
  let start = 0
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (depth === 0 && c === '$' && value[i + 1] === '{') {
      if (current.trim() !== '') segments.push({ text: current, offset: baseOffset + start })
      current = ''
      depth += 1
      i += 1
      // 记录 ${ 之后的位置
      continue
    }
    if (depth > 0) {
      if (c === '{') depth += 1
      else if (c === '}') depth -= 1
      continue
    }
    if (current === '') start = i
    current += c
  }
  if (current.trim() !== '') segments.push({ text: current, offset: baseOffset + start })
  return segments
}

/**
 * 遍历目录收集文件（相对路径，使用 `/`）。
 * @param {string} root
 * @param {string[]} includeDirs
 * @param {{extensions:string[], skipSuffixes:string[], skipDirNames:string[]}} scan
 * @returns {Promise<string[]>}
 */
export async function listSourceFiles(root, includeDirs, scan) {
  const extensions = scan.extensions ?? ['.ts', '.tsx']
  const skipSuffixes = scan.skipSuffixes ?? []
  const skipDirs = new Set(scan.skipDirNames ?? [])
  const skipFiles = new Set((scan.skipFiles ?? []).map(file => String(file).replace(/\\/g, '/')))
  const out = []

  const walk = async (relativeDir) => {
    const absolute = path.join(root, relativeDir)
    let entries
    try {
      entries = await readdir(absolute, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const relative = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue
        await walk(relative)
        continue
      }
      if (!entry.isFile()) continue
      if (skipSuffixes.some(suffix => entry.name.endsWith(suffix))) continue
      if (skipFiles.has(relative)) continue
      if (!extensions.some(ext => entry.name.endsWith(ext))) continue
      out.push(relative)
    }
  }

  for (const dir of includeDirs) await walk(dir.replace(/\/$/, ''))
  return out.sort()
}

/**
 * 读取一个文件并解析。
 * @param {string} absolute
 * @param {string} relative
 * @param {{rules:object, glossary:object, hazards:object[], whitelist:object[]}} ruleSet
 * @param {{codeSkill?:boolean, includeWhitelisted?:boolean}} options
 * @returns {Promise<{findings:object[], counts:object, skipped?:string}>}
 */
async function scanFileContent(text, relative, ruleSet, options) {
  const findings = []
  const counts = { translate: 0, whitelist: 0, hazard: 0, chinese: 0, identifier: 0, empty: 0 }
  const analysis = analyze(text)
  const masked = maskedSource(text, analysis.states)
  const module = moduleOf(relative, ruleSet.rules)
  const keepEnglish = new Set((ruleSet.glossary?.keepEnglish ?? []).map(name => String(name).toLowerCase()))
  const push = (index, value, kind, context) => {
    // 术语表登记为「保留英文」的专名与协议名不进待翻：Headplane、MagicDNS、Content-Type 一类。
    const verdict = keepEnglish.has(value.trim().toLowerCase())
      ? { category: 'whitelist', reason: '保留英文专名', confidence: 'high' }
      : classifyValue(value, ruleSet, { context })
    counts[verdict.category] = (counts[verdict.category] ?? 0) + 1
    if (verdict.category !== 'translate' && verdict.category !== 'hazard') {
      if (!(options.includeWhitelisted === true && verdict.category === 'whitelist')) return
    }
    const pos = positionOf(analysis, index)
    const hazard = verdict.hazard ?? findHazard(value, ruleSet)
    findings.push({
      id: findingId(relative, index, value),
      file: relative,
      line: pos.line,
      column: pos.column,
      offset: index,
      kind,
      value: value.trim(),
      category: verdict.category,
      reason: verdict.reason,
      confidence: verdict.confidence,
      module,
      hints: termHints(value, ruleSet.glossary, `${relative} ${value}`),
      ...hazard === null ? {} : {
        hazard: {
          id: hazard.id,
          kind: hazard.kind,
          reason: hazard.reason,
          expectedFiles: hazard.expectedFiles ?? [],
        },
      },
    })
  }

  // 1) 字符串与模板
  for (const token of analysis.tokens) {
    if (token.kind === 'string') {
      if (!token.closed) continue
      if (token.value.trim() === '') continue
      if (LOG_LINE.test(lineWindowAt(text, token.start, 2))) continue
      if (DEVELOPER_ERROR.test(lineAt(text, token.start))) continue
      if (COMPARE_LINE.test(lineAt(text, token.start))) continue
      if (RESPONSE_LINE.test(lineAt(text, token.start))) continue
      const attribute = keyBefore(text, analysis.states, token.start, '=')
      if (attribute !== null && isCodeAttribute(attribute)) continue
      if (attribute !== null && TEXT_ATTRIBUTES.has(attribute)) {
        push(token.start, token.value, attribute === 'placeholder' ? 'placeholder' : 'jsx-attr', 'jsx-attr')
        continue
      }
      const labelKey = keyBefore(text, analysis.states, token.start, ':')
      if (labelKey !== null && CODE_KEYS.has(labelKey)) continue
      if (labelKey !== null && LABEL_KEYS.has(labelKey)) {
        push(token.start, token.value, 'prop-label', 'prop-label')
        continue
      }
      const call = callNameBefore(text, analysis.states, token.start)
      if (call !== null && LOG_CALL_PREFIXES.some(prefix => call === prefix || call.startsWith(`${prefix}.`))) continue
      if (call !== null && MESSAGE_CALLS.has(call)) {
        if (call === 'headscaleErrorMessage') continue // 透传上游文案，不翻
        push(token.start, token.value, 'server-message', 'server-message')
        continue
      }
      if (DIRECTIVES.has(token.value.trim())) continue
      push(token.start, token.value, 'string', 'string')
      continue
    }
    if (token.kind === 'template') {
      if (LOG_LINE.test(lineWindowAt(text, token.start, 2))) continue
      if (COMPARE_LINE.test(lineAt(text, token.start))) continue
      if (COMMAND_TEXT.test(token.value.trim())) continue
      const attribute = keyBefore(text, analysis.states, token.start, '=')
      if (attribute !== null && isCodeAttribute(attribute)) continue
      const isAttr = attribute !== null && TEXT_ATTRIBUTES.has(attribute)
      const isLabel = !isAttr && keyBefore(text, analysis.states, token.start, ':') !== null
      const call = isAttr || isLabel ? null : callNameBefore(text, analysis.states, token.start)
      const isMessage = call !== null && MESSAGE_CALLS.has(call) && call !== 'headscaleErrorMessage'
      const kind = isAttr ? 'jsx-attr' : isLabel ? 'prop-label' : isMessage ? 'server-message' : 'template'
      const context = isAttr ? 'jsx-attr' : isLabel ? 'prop-label' : isMessage ? 'server-message' : 'template'
      for (const segment of templateSegments(token.value, token.contentStart)) {
        if (segment.text.trim() === '') continue
        if (looksLikeCodeFragment(segment.text)) continue
        push(segment.offset, segment.text, kind, context)
      }
    }
  }

  // 2) 标签之间的文本
  const textPattern = />\s*([A-Za-z][^<>{}]{2,}?)\s*</g
  let match
  while ((match = textPattern.exec(masked)) !== null) {
    const value = match[1]
    if (looksLikeCodeFragment(value)) continue
    // 属性值已被遮罩，这里剩下的才可能是文本
    push(match.index + match[0].indexOf(match[1]), value, 'jsx-text', 'jsx-text')
  }

  // 3) 整行裸文本（前后都是标签）
  if (relative.endsWith('.tsx')) {
    const lines = text.split(/\r\n|\r|\n/)
    let offset = 0
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const trimmed = line.trim()
      const lineStart = offset
      offset += line.length + 1
      if (trimmed.length < 2 || trimmed.length > 120) continue
      if (!/^[A-Za-z][A-Za-z0-9 ,.'’!?():;-]*$/.test(trimmed)) continue
      if (MEMBER_EXPRESSION.test(trimmed)) continue
      if (looksLikeCodeFragment(trimmed)) continue
      // JS 关键字单独占一行时是代码，不是文案。
      if (JS_KEYWORDS.has(trimmed)) continue
      const previous = (lines[i - 1] ?? '').trim()
      const next = (lines[i + 1] ?? '').trim()
      // 相邻行可能是标签、表达式容器 `{...}` 或自闭合标签的续行。
      const tagLine = (value) => /<\/?[A-Za-z][^>]*>$/.test(value)
        || /^<\/?[A-Za-z][^>]*>$/.test(value)
        || /^\{\s*$/.test(value)
        || /^\}$/.test(value)
      const nearTag = /[<>]\s*$/.test(previous) || /^<[A-Za-z/>]/.test(next)
        || tagLine(previous) || tagLine(next)
      if (!nearTag) continue
      const column = line.indexOf(trimmed)
      push(lineStart + column, trimmed, 'bare-text', 'bare-text')
    }
  }

  // 4) 统计已汉化文本（含 JSX 里的中文），用于报告里的「已含中文」计数
  const chinesePattern = />[^<>{}]*[\u4e00-\u9fff][^<>{}]*</g
  while ((match = chinesePattern.exec(masked)) !== null) counts.chinese += 1

  // 同一处的重复命中只保留一条：`or` 这种夹在标签之间的裸文本，
  // `>…<` 规则会连同行尾换行抓一次，整行裸文本规则再从行首抓一次，
  // 两个偏移只差换行符。同值且偏移相近才算重复，避免合并真正的两处。
  const priority = { 'jsx-attr': 6, 'prop-label': 5, 'server-message': 4, placeholder: 4, 'jsx-text': 3, 'bare-text': 2, template: 1, string: 0 }
  const kept = []
  for (const finding of findings) {
    const duplicate = kept.find(existing => existing.value === finding.value
      && Math.abs(existing.offset - finding.offset) <= 2)
    if (duplicate === undefined) {
      kept.push(finding)
      continue
    }
    if ((priority[finding.kind] ?? 0) > (priority[duplicate.kind] ?? 0)) {
      kept[kept.indexOf(duplicate)] = finding
    }
  }
  return { findings: kept.sort((a, b) => a.offset - b.offset), counts }
}

/**
 * 扫描单个文件。
 * @param {string} root
 * @param {string} relative
 * @param {object} ruleSet
 * @param {object} options
 * @returns {Promise<{file:string, findings:object[], counts:object, skipped?:string}>}
 */
export async function scanFile(root, relative, ruleSet, options = {}) {
  const absolute = path.join(root, relative)
  try {
    const info = await stat(absolute)
    if (info.size > (ruleSet.rules.scan?.maxFileBytes ?? 2097152)) {
      return { file: relative, findings: [], counts: {}, skipped: `文件过大（${info.size} 字节）` }
    }
    const buffer = await readFile(absolute)
    const text = buffer.toString('utf8')
    if (text.includes('\uFFFD')) {
      return { file: relative, findings: [], counts: {}, skipped: '不是有效的 UTF-8' }
    }
    const scanned = await scanFileContent(text, relative, ruleSet, options)
    return { file: relative, ...scanned }
  } catch (error) {
    return { file: relative, findings: [], counts: {}, skipped: `读取失败：${error.message}` }
  }
}

/**
 * 扫描整个 app/。
 * @param {string} root
 * @param {object} ruleSet
 * @param {{mode?:'hotspots'|'full', paths?:string[], includeWhitelisted?:boolean}} options
 * @returns {Promise<{root:string, findings:object[], counts:object, modules:object[], files:number, skipped:object[]}>}
 */
export async function scanTree(root, ruleSet, options = {}) {
  const scan = ruleSet.rules.scan ?? {}
  const files = await listSourceFiles(root, scan.includeDirs ?? ['app'], scan)
  const hotspots = (scan.hotspotDirs ?? []).map(dir => dir.replace(/\\/g, '/'))
  const selected = files.filter((file) => {
    if (Array.isArray(options.paths) && options.paths.length > 0) {
      return options.paths.some(prefix => file === prefix || file.startsWith(prefix.replace(/\\/g, '/')))
    }
    if (options.mode === 'hotspots') {
      return hotspots.some(dir => file.startsWith(`${dir}/`))
    }
    return true
  })

  const findings = []
  const skipped = []
  const moduleTotals = new Map()
  const totals = { translate: 0, hazard: 0, whitelist: 0, chinese: 0, identifier: 0, empty: 0 }
  for (const file of selected) {
    // 受保护路径不翻，也不列进待翻清单（启动配置错误、hp-agent、OIDC provider 等）。
    if (protectionOf(file, ruleSet.rules).protected) continue
    const result = await scanFile(root, file, ruleSet, {
      includeWhitelisted: options.includeWhitelisted === true,
    })
    if (result.skipped !== undefined) {
      skipped.push({ file: result.file, reason: result.skipped })
      continue
    }
    for (const [key, value] of Object.entries(result.counts)) {
      totals[key] = (totals[key] ?? 0) + value
    }
    findings.push(...result.findings)
    const module = moduleOf(file, ruleSet.rules)
    const bucket = moduleTotals.get(module) ?? { module, findings: 0, files: 0, hazards: 0 }
    bucket.findings += result.findings.filter(item => item.category === 'translate').length
    bucket.hazards += result.findings.filter(item => item.category === 'hazard').length
    bucket.files += 1
    moduleTotals.set(module, bucket)
  }

  findings.sort((left, right) => left.file.localeCompare(right.file) || left.offset - right.offset)

  const counts = {
    translate: totals.translate,
    hazard: totals.hazard,
    whitelist: totals.whitelist,
    chinese: totals.chinese,
    identifier: totals.identifier,
    empty: totals.empty,
    total: findings.length,
  }

  const modules = [...moduleTotals.values()]
    .sort((left, right) => moduleOrder(left.module, ruleSet.rules) - moduleOrder(right.module, ruleSet.rules))

  return {
    root,
    files: selected.length,
    findings,
    counts,
    modules,
    skipped,
  }
}
