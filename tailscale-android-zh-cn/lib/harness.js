/**
 * 构建期（AAPT2）风险检查。
 *
 * 只收录**有实证**的规则，每条都标注依据，避免「凭印象加规则、结果全是误报」。
 *
 * 依据（AOSP string-resource 文档 + 本仓库上游实际写法）：
 *  - `<` 是 XML 语法字符，资源值里不转义就是解析错误；
 *    想字面显示尖括号必须转义为 `&lt;` / `&gt;`。
 *  - `>` 单独出现并不违反 XML；本仓库 `values/strings.xml` 的
 *    `enter_code_to_connect_to_tailnet` 原文就写着 `Machines > Add device` 且正常构建，
 *    因此 `>` 只报 warn，不按错误处理。
 *  - `'` 必须写成 `\'`，或整段用 `"…"` 包裹，否则 aapt 直接拒绝。
 *  - 空白折叠发生在 XML 解析之后：值首尾的空格会被收掉，要保留必须 `"…"` 包裹或用 `\u0020`。
 *    但 XML 解析器**本来就会**把属性与文本里的换行、缩进变成一个普通空格，
 *    所以 `<string name="x">\n   foo</string>` 这类源码排版换行不是问题——
 *    只有同一行内紧跟标签的裸空格才是真的会被吃掉（参见 `empty`）。
 */

/**
 * 取掉合法实体与反斜杠转义，只留真正裸露的语法字符。
 * @param {string} text
 * @returns {string}
 */
function stripEntitiesAndEscapes(text) {
  return text
    .replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, '')
    .replace(/\\./g, '')
}

/**
 * 从 raw 里取出转义敏感的命中。
 * @param {string} raw 资源节点里的原始文本（未反转义）
 * @returns {{code:string, severity:'error'|'warn', detail:string}[]}
 */
export function scanRawForBuildHazards(raw) {
  const text = String(raw ?? '')
  const bare = stripEntitiesAndEscapes(text)
  const hits = []

  if (bare.includes('<')) {
    hits.push({ code: 'raw-lt', severity: 'error', detail: '出现未转义的字面量 <（需写成 &lt;），XML 解析会失败' })
  }
  if (bare.includes('>')) {
    // 不是构建错误：XML 允许文本里的 >。仅提示——真要字面显示尖括号时官方建议两端都转义。
    hits.push({ code: 'raw-gt', severity: 'warn', detail: '值里有字面量 >。XML 允许这样写（上游 enter_code_to_connect_to_tailnet 就是这么写的），不影响构建；若要字面显示尖括号，官方建议写成 &lt; / &gt;' })
  }
  if (/(^|[^\\])(\\\\)*'/.test(text)) {
    hits.push({ code: 'apostrophe', severity: 'error', detail: '出现未转义的单引号（需写成 \\\'，或整段用 "…" 包裹），aapt 会报错' })
  }
  if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+|#x[0-9a-fA-F]+;)/.test(text)) {
    hits.push({ code: 'ampersand', severity: 'error', detail: '出现未转义的 &（需写成 &amp;）' })
  }

  // 首尾空白：只认「同一行内、紧贴标签」的裸空格。
  // 换行 + 缩进会被 XML 解析器变成一个普通空格，属于源码排版，不在此列。
  //
  // 严重度只给 warn，不是 error：本仓库**上游英文**的 bug_report_instructions_suffix
  // 就写着裸前导空格的 " and include…"，中文译文照抄同一形态，两者对等。
  // 真要吹毛求疵也该先改上游，插件不该把「和上游一致」判成错误。
  const trimmedEnd = text.replace(/[ \t]+$/, '')
  if (/^[ \t]/.test(text)) {
    hits.push({ code: 'leading-space', severity: 'warn', detail: '值的开头是裸空格。Android 会在 XML 解析后折叠它（上游英文原文也是这个形态，通常可忽略）；若布局确实依赖这个空格，应改成 "…" 或 \\u0020' })
  }
  if (/[ \t]$/.test(trimmedEnd)) {
    hits.push({ code: 'trailing-space', severity: 'warn', detail: '值的结尾是裸空格。Android 会在 XML 解析后折叠它（上游英文原文也是这个形态，通常可忽略）；若确实依赖这个空格，应改成 "…" 或 \\u0020' })
  }
  return hits
}

/**
 * 写盘前的闸门：面对用户即将提交的**未转义译文**。
 *
 * 与 check 不同，这里能在 dry-run 阶段就拦下来，不用等 AAPT2 甩一行 "at line N"。
 * 只拦真正会失败的：`<` 与裸单引号。`>` 仅提示。
 * @param {string} value 未转义的译文
 * @returns {{code:string, severity:'error'|'warn', detail:string}[]}
 */
export function scanValueForBuildHazards(value) {
  const text = String(value ?? '')
  const hits = []
  if (text.includes('<')) {
    hits.push({ code: 'raw-lt', severity: 'error', detail: '译文含 <，会被写成字面量，需改成 &lt; 或换一种写法' })
  }
  if (text.includes('>')) {
    hits.push({ code: 'raw-gt', severity: 'warn', detail: '译文含 >，XML 允许（上游也有同样写法），不影响构建；如需字面显示尖括号请用 &gt;' })
  }
  if (/(^|[^\\])'/.test(text)) {
    hits.push({ code: 'apostrophe', severity: 'error', detail: '译文含未转义单引号，aapt 会报错' })
  }
  return hits.filter(hit => hit.severity === 'error')
}

/**
 * 极简 XML 良构性检查：只覆盖资源文件会出现的形态（元素、属性、自闭合、注释、实体）。
 * 不引第三方库；目的是在写盘前发现「漏了闭合」「多了一个 <」这类硬伤，
 * 免得 AAPT2 只回一行 "at line N"。
 * @param {string} text
 * @returns {{ok:boolean, detail:string}}
 */
export function checkWellFormed(text) {
  const source = String(text ?? '')
  const stack = []
  let i = 0
  const n = source.length
  while (i < n) {
    if (source[i] !== '<') {
      i += 1
      continue
    }
    if (source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4)
      if (end === -1) return { ok: false, detail: '注释未闭合' }
      i = end + 3
      continue
    }
    if (source.startsWith('<![CDATA[', i)) {
      const end = source.indexOf(']]>', i)
      if (end === -1) return { ok: false, detail: 'CDATA 未闭合' }
      i = end + 3
      continue
    }
    if (source.startsWith('<?', i)) {
      const end = source.indexOf('?>', i)
      if (end === -1) return { ok: false, detail: 'XML 声明未闭合' }
      i = end + 2
      continue
    }
    const end = source.indexOf('>', i)
    if (end === -1) return { ok: false, detail: '标签在偏移 ' + i + ' 处未闭合' }
    const tag = source.slice(i + 1, end).trim()
    if (tag.startsWith('/')) {
      const name = tag.slice(1).trim()
      const top = stack.pop()
      if (top !== name) return { ok: false, detail: '</' + name + '> 与 <' + (top ?? '无') + '> 不匹配' }
    } else if (!tag.endsWith('/')) {
      const name = tag.split(/\s/)[0]
      if (name !== '') stack.push(name)
    }
    i = end + 1
  }
  if (stack.length > 0) return { ok: false, detail: '仍有未闭合的标签：' + stack.join(', ') }
  return { ok: true, detail: '' }
}
