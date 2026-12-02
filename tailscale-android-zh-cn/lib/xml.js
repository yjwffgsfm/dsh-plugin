/**
 * Android 资源 XML 解析：只需要处理 strings.xml / string-arrays.xml 的有限语法。
 * 用正则逐条抓取，保留原始行号，便于报告定位；不依赖任何第三方 XML 库。
 */

const STRING_RE = /<string\b([^>]*)>([\s\S]*?)<\/string>/g
const ARRAY_RE = /<string-array\b([^>]*)>([\s\S]*?)<\/string-array>/g
const ITEM_RE = /<item\b[^>]*>([\s\S]*?)<\/item>/g
const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*"([^"]*)"/g

/**
 * 解析属性串。
 * @param {string} source
 * @returns {Record<string,string>}
 */
function parseAttrs(source) {
  const attrs = {}
  let match
  ATTR_RE.lastIndex = 0
  while ((match = ATTR_RE.exec(source)) !== null) attrs[match[1]] = match[2]
  return attrs
}

/**
 * 计算某个字符偏移在第几行（1 起）。
 * @param {string} text
 * @param {number} offset
 * @returns {number}
 */
function lineAt(text, offset) {
  let line = 1
  for (let i = 0; i < offset && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1
  return line
}

/**
 * 解析一份 strings.xml。
 * @param {string} text
 * @param {string} file 相对路径，写进结果
 * @returns {{strings:object[], arrays:object[]}}
 */
export function parseStringsXml(text, file) {
  const strings = []
  let match
  STRING_RE.lastIndex = 0
  while ((match = STRING_RE.exec(text)) !== null) {
    const attrs = parseAttrs(match[1])
    const value = match[2]
    strings.push({
      kind: 'string',
      file,
      name: attrs.name ?? '',
      translatable: attrs.translatable !== 'false',
      raw: value,
      value: stripOuterQuotes(unescapeAndroid(value)),
      line: lineAt(text, match.index),
    })
  }
  const arrays = []
  ARRAY_RE.lastIndex = 0
  while ((match = ARRAY_RE.exec(text)) !== null) {
    const attrs = parseAttrs(match[1])
    const body = match[2]
    const items = []
    let item
    ITEM_RE.lastIndex = 0
    while ((item = ITEM_RE.exec(body)) !== null) {
      items.push({ raw: item[1], value: stripOuterQuotes(unescapeAndroid(item[1])), line: lineAt(text, match.index + item.index) })
    }
    arrays.push({
      kind: 'string-array',
      file,
      name: attrs.name ?? '',
      translatable: attrs.translatable !== 'false',
      items,
      line: lineAt(text, match.index),
    })
  }
  return { strings, arrays }
}

/** Android 控制字符转义表。 */
const UNESCAPE = { n: '\n', t: '\t', u: null, '\\': '\\', "'": "'", '"': '"' }

/**
 * 把 Android 字符串资源里的转义还原成真实字符，用于比较与校验。
 * \uXXXX 只处理常见形式。
 * @param {string} raw
 * @returns {string}
 */
/**
 * 去掉 Android 用来「保留首尾空白」的外层双引号。
 * \"..."\" 这种包裹只是语法，不属于实际文本内容。
 * @param {string} value
 * @returns {string}
 */
function stripOuterQuotes(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1)
  return value
}

function unescapeAndroid(raw) {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = raw[i + 1]
    if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))) {
      out += String.fromCharCode(Number.parseInt(raw.slice(i + 2, i + 6), 16))
      i += 5
      continue
    }
    if (Object.hasOwn(UNESCAPE, next) && UNESCAPE[next] !== null) {
      out += UNESCAPE[next]
      i += 1
      continue
    }
    out += ch
  }
  return out
}

/**
 * XML 转义：只转义未转义的 &。
 * @param {string} value
 * @returns {string}
 */
export function escapeXmlText(value) {
  return String(value).replace(/&(?!(?:amp|lt|gt|quot|#\d+);)/g, '&amp;')
}

/**
 * 取出全部 @string/xxx 引用。
 * @param {string} text
 * @returns {string[]}
 */
export function stringRefs(text) {
  const refs = []
  const re = /@string\/([A-Za-z0-9_.]+)/g
  let match
  while ((match = re.exec(text)) !== null) refs.push(match[1])
  return refs
}

/**
 * 提取占位符（保持原始写法与顺序）。
 * @param {string} value 已反转义的文本
 * @returns {string[]}
 */
export function placeholdersOf(value) {
  const found = []
  const re = /%(\d+\$)?[-#+ 0,(]*\d*(\.\d+)?[a-zA-Z]/g
  let match
  while ((match = re.exec(String(value))) !== null) found.push(match[0])
  return found
}
