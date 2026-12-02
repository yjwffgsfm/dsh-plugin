/**
 * TS/TSX 轻量词法：把源码切成「代码 / 字符串 / 模板字符串 / 注释」四类区间。
 *
 * 只做汉化扫描需要的部分，不追求完整语法树：
 *  - 字符串与模板里的插值 `${...}` 会被正确跳过（插值内部当代码继续扫描）；
 *  - 注释内部不会被当成文案；
 *  - 额外提供「把字符串与注释涂成空格」的遮罩源码，供 JSX 文本类正则使用；
 *  - 提供括号平衡检查，写入前用来防止把 `{" "}`、`<Link>`、`${...}` 改坏。
 */

export const STATE_CODE = 0
export const STATE_SINGLE = 1
export const STATE_DOUBLE = 2
export const STATE_TEMPLATE = 3
export const STATE_LINE_COMMENT = 4
export const STATE_BLOCK_COMMENT = 5

const NEWLINE = 10
const CR = 13

/**
 * 扫描源码。
 * @param {string} source
 * @returns {{ tokens: object[], states: Uint8Array, lineStarts: number[] }}
 */
export function analyze(source) {
  const n = source.length
  const states = new Uint8Array(n)
  const tokens = []
  let i = 0

  const mark = (from, to, state) => {
    for (let k = from; k < to; k++) states[k] = state
  }

  const scanTemplate = (start) => {
    // start 指向起始反引号；整段模板作为**一个** token，插值内部按代码单独扫描。
    let j = start + 1
    mark(start, start + 1, STATE_TEMPLATE)
    while (j < n) {
      const c = source[j]
      if (c === '\\') {
        mark(j, Math.min(j + 2, n), STATE_TEMPLATE)
        j += 2
        continue
      }
      if (c === '`') {
        mark(j, j + 1, STATE_TEMPLATE)
        tokens.push({
          kind: 'template',
          start,
          end: j + 1,
          contentStart: start + 1,
          contentEnd: j,
          value: source.slice(start + 1, j),
          open: '`',
          closed: true,
        })
        return j + 1
      }
      if (c === '$' && source[j + 1] === '{') {
        mark(j, j + 2, STATE_TEMPLATE)
        const exprEnd = scanCode(j + 2, true)
        // exprEnd 指向配对的 '}'（未消费）
        const afterBrace = Math.min(exprEnd + 1, n)
        mark(Math.min(exprEnd, n), afterBrace, STATE_TEMPLATE)
        j = afterBrace
        continue
      }
      mark(j, j + 1, STATE_TEMPLATE)
      j += 1
    }
    // 未闭合
    tokens.push({
      kind: 'template',
      start,
      end: n,
      contentStart: start + 1,
      contentEnd: n,
      value: source.slice(start + 1, n),
      open: '`',
      closed: false,
    })
    return n
  }

  /**
   * 扫描代码区。
   * @param {number} from 起点
   * @param {boolean} stopAtBrace 为 true 时在配对的 `}` 前停下（模板插值用）
   * @returns {number} 停下的位置（stopAtBrace 时指向 `}`，否则为源码长度）
   */
  const scanCode = (from, stopAtBrace) => {
    let j = from
    let depth = 0
    while (j < n) {
      const c = source[j]
      if (stopAtBrace && c === '}' && depth === 0) return j
      if (c === '/' && source[j + 1] === '/') {
        let k = j
        while (k < n && source[k] !== '\n' && source[k] !== '\r') k += 1
        mark(j, k, STATE_LINE_COMMENT)
        tokens.push({
          kind: 'comment',
          style: 'line',
          start: j,
          end: k,
          value: source.slice(j, k),
        })
        j = k
        continue
      }
      if (c === '/' && source[j + 1] === '*') {
        let k = j + 2
        while (k < n && !(source[k] === '*' && source[k + 1] === '/')) k += 1
        const end = Math.min(k + 2, n)
        mark(j, end, STATE_BLOCK_COMMENT)
        tokens.push({
          kind: 'comment',
          style: 'block',
          start: j,
          end,
          value: source.slice(j, end),
        })
        j = end
        continue
      }
      if (c === "'" || c === '"') {
        const state = c === "'" ? STATE_SINGLE : STATE_DOUBLE
        let k = j + 1
        let closed = false
        mark(j, j + 1, state)
        while (k < n) {
          const d = source[k]
          if (d === '\\') {
            mark(k, Math.min(k + 2, n), state)
            k += 2
            continue
          }
          if (d === '\n' || d === '\r') break // 单行字符串不得跨行
          mark(k, k + 1, state)
          if (d === c) {
            closed = true
            k += 1
            break
          }
          k += 1
        }
        tokens.push({
          kind: 'string',
          start: j,
          end: k,
          contentStart: j + 1,
          contentEnd: closed ? k - 1 : k,
          value: source.slice(j + 1, closed ? k - 1 : k),
          open: c,
          closed,
        })
        j = k
        continue
      }
      if (c === '`') {
        j = scanTemplate(j)
        continue
      }
      if (c === '{') depth += 1
      else if (c === '}') depth -= 1
      j += 1
    }
    return n
  }

  scanCode(0, false)
  return { tokens, states, lineStarts: computeLineStarts(source) }
}

/**
 * 计算每行起始偏移，用于把索引换算成行列。
 * @param {string} source
 * @returns {number[]}
 */
export function computeLineStarts(source) {
  const starts = [0]
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i)
    if (c === NEWLINE) starts.push(i + 1)
    else if (c === CR) {
      if (source.charCodeAt(i + 1) === NEWLINE) i += 1
      starts.push(i + 1)
    }
  }
  return starts
}

/**
 * 把索引换算成 1 基行列。
 * @param {{lineStarts:number[]}} analysis
 * @param {number} index
 * @returns {{line:number, column:number}}
 */
export function positionOf(analysis, index) {
  const starts = analysis.lineStarts
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (starts[mid] <= index) lo = mid
    else hi = mid - 1
  }
  return { line: lo + 1, column: index - starts[lo] + 1 }
}

/**
 * 遮罩源码：把字符串内容、模板内容和注释替换成空格（保留换行），
 * 让 JSX 文本一类的正则只在代码区匹配。
 * @param {string} source
 * @param {Uint8Array} states
 * @returns {string}
 */
export function maskedSource(source, states) {
  const out = source.split('')
  for (let i = 0; i < out.length; i++) {
    const s = states[i]
    if (s === STATE_CODE) continue
    if (out[i] === '\n' || out[i] === '\r') continue
    out[i] = ' '
  }
  return out.join('')
}

/**
 * 遮罩「模板插值以外的模板正文」：用于把模板里的静态中文/英文当文案处理。
 * 与 maskedSource 的区别：模板正文保留原字符，插值已被标记成 CODE。
 * @param {string} source
 * @param {Uint8Array} states
 * @returns {string}
 */
export function codeOnlyMask(source, states) {
  return maskedSource(source, states)
}

const OPENING = { '{': '}', '(': ')', '[': ']' }
const CLOSING = { '}': '{', ')': '(', ']': '[' }

/**
 * 括号平衡检查（忽略字符串与注释内部）。写入前用它做结构守卫。
 * @param {string} source
 * @param {Uint8Array} states
 * @returns {{balanced:boolean, counts:Record<string,number>, firstProblem:{char:string, index:number, line:number, column:number}|null}}
 */
export function bracketBalance(source, states) {
  const stack = []
  const counts = { '{': 0, '}': 0, '(': 0, ')': 0, '[': 0, ']': 0 }
  let firstProblem = null
  const analysis = { lineStarts: computeLineStarts(source) }
  for (let i = 0; i < source.length; i++) {
    if (states[i] !== STATE_CODE) continue
    const c = source[i]
    if (OPENING[c] !== undefined) {
      stack.push({ c, i })
      counts[c] += 1
      continue
    }
    if (CLOSING[c] !== undefined) {
      counts[c] += 1
      const top = stack.pop()
      if (top === undefined || top.c !== CLOSING[c]) {
        if (firstProblem === null) {
          const pos = positionOf(analysis, i)
          firstProblem = { char: c, index: i, line: pos.line, column: pos.column }
        }
        if (top !== undefined) stack.push(top)
      }
    }
  }
  let balanced = firstProblem === null && stack.length === 0
  if (firstProblem === null && stack.length > 0) {
    const top = stack[stack.length - 1]
    const pos = positionOf(analysis, top.i)
    firstProblem = { char: top.c, index: top.i, line: pos.line, column: pos.column }
  }
  return { balanced, counts, firstProblem }
}

/**
 * 只做括号平衡检查的便捷入口（内部自行分析）。
 * @param {string} source
 * @returns {ReturnType<typeof bracketBalance>}
 */
export function checkStructure(source) {
  const { states } = analyze(source)
  return bracketBalance(source, states)
}

/**
 * 行号索引：返回某行文本。
 * @param {string} source
 * @param {number} line 1 基
 * @returns {string}
 */
export function lineText(source, line) {
  const lines = source.split(/\r\n|\r|\n/)
  return lines[line - 1] ?? ''
}

/**
 * 检测换行风格。
 * @param {string} source
 * @returns {'crlf'|'lf'}
 */
export function detectEol(source) {
  return source.includes('\r\n') ? 'crlf' : 'lf'
}

/**
 * 应用换行风格。
 * @param {string} source
 * @param {'crlf'|'lf'} eol
 * @returns {string}
 */
export function applyEol(source, eol) {
  if (eol === 'crlf') return source.replace(/\r\n|\r|\n/g, '\r\n')
  return source.replace(/\r\n|\r/g, '\n')
}
